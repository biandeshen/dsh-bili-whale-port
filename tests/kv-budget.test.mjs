// 本地模型上下文预算：KV 缓存算式 + GGUF 元数据解析（2026-11-21 主人反问后补的）。
//
// 现场：我把 `maxTokens` 从 500000 砍到 12000，理由是"本地模型吃不下那么大的窗口"。
// 纯猜。实测 160k 全在显存里、预填充 1800 tok/s；192k 才溢出、掉到 43 tok/s。
//
// 判据（三条，各自独立成立）：
//   1. 混合架构里 KV 只按**全注意力层**算——Qwen3.5 是 32 层里 8 层，
//      当成 32 层会高估 4 倍，把 160k 误判成"必须 30 GiB"
//   2. 算出的上界必须与实测互验（11G 上算 175k~184k，实测 160k 满速 / 192k 溢出）
//   3. 缺参数要抛错，不许静默返回 0——0 看起来像"这卡装不下任何上下文"，
//      实际是调用方漏传（本库第一版就是这样，查了很久）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { kvBytesPerToken, maxContextFor, pickContext, readGgufFacts, ggufMetaBufferBytes } from '../scripts/lib/kv-budget.mjs'

/** 实测用的那个模型的元数据（M 盘 Jackrong Q4_K_S）。文件不在就跳过文件类断言。 */
const GGUF = 'M:/MyAI/huggingface/models/Jackrong/Qwen3.5-9B-DeepSeek-V4-Flash-GGUF/Qwen3.5-9B-DeepSeek-V4-Flash-Q4_K_S.gguf'
const HAS_GGUF = fs.existsSync(GGUF)

// ── 算式 ────────────────────────────────────────────────────────────

test('全注意力层：32 层 / 间隔 4 = 8 层，不是 32', () => {
  const kv = kvBytesPerToken({ blockCount: 32, fullAttentionInterval: 4, headCountKv: 4, keyLength: 256, valueLength: 256 })
  assert.equal(kv.fullLayers, 8)
  // 4 头 × (256+256) × 8 层 × 2 字节 = 32768
  assert.equal(kv.elementsPerToken, 16384)
  assert.equal(kv.bytesPerToken, 32768)
})

test('纯注意力模型（无 full_attention_interval）：每层都算', () => {
  const kv = kvBytesPerToken({ blockCount: 32, headCountKv: 8, keyLength: 128, valueLength: 128 })
  assert.equal(kv.fullLayers, 32)
  assert.equal(kv.elementsPerToken, 8 * 256 * 32)
})

test('q8 KV 是 f16 的一半', () => {
  const meta = { blockCount: 32, fullAttentionInterval: 4, headCountKv: 4, keyLength: 256, valueLength: 256 }
  assert.equal(kvBytesPerToken(meta, 2).bytesPerToken, 32768)
  assert.equal(kvBytesPerToken(meta, 1).bytesPerToken, 16384)
})

// ── 逐层 KV 头 + 滑动窗口（Gemma 4 型）────────────────────────────
// 真实元数据（M:/.../gemma-4-12B-it-QAT-Q4_0.gguf）：
//   48 层；head_count_kv = [8,8,8,8,8,1, 8,8,8,8,8,1, …]
//   sliding_window_pattern = [T,T,T,T,T,F, T,T,T,T,T,F, …]
// 即：滑动层（pattern=true）8 头、全局层（pattern=false）1 头，每 6 层一个全局层。
// sliding_window=1024；滑动层 key/value 各 256，全局层各 512。

test('逐层 KV 头：全局层与滑动层分开计，不再读成 NaN', () => {
  const perLayer = Array.from({ length: 48 }, (_, i) => (i % 6 === 5 ? 1 : 8))
  const pattern = Array.from({ length: 48 }, (_, i) => i % 6 !== 5) // true = 滑动窗口层
  const kv = kvBytesPerToken({
    blockCount: 48, headCountKvPerLayer: perLayer, slidingWindowPattern: pattern,
    slidingWindow: 1024, keyLength: 512, valueLength: 512, swaKeyLength: 256, swaValueLength: 256,
  })
  assert.equal(kv.fullLayers, 8, '每 6 层一个全局层 → 48/6 = 8')
  assert.equal(kv.windowLayers, 40)
  // 全局层每 token：8 层 × 1 头 × (512+512) × 2 字节 = 16384
  assert.equal(kv.bytesPerToken, 8 * 1 * 1024 * 2)
  // 滑动层封顶：40 层 × 8 头 × (256+256) × 1024 位置 × 2 字节
  assert.equal(kv.fixedElements, 40 * 8 * 512 * 1024)
  assert.equal(kv.fixedBytes, 320 * 1024 ** 2, '实测封顶 320 MiB')
  assert.equal(kv.hasSlidingWindow, true)
})

test('滑动窗口的固定开销从可用显存里扣掉', () => {
  const base = { vramBytes: 11264 * 1024 ** 2, weightsBytes: 6.5 * 1024 ** 3, bytesPerToken: 16384 }
  const without = maxContextFor(base).maxContext
  const withFixed = maxContextFor({ ...base, fixedBytes: 320 * 1024 ** 2 }).maxContext
  assert.ok(withFixed < without, '固定开销应压低上限')
  // 扣 320 MiB、每 token 16 KiB → 少约 20,480 token
  assert.ok(Math.abs((without - withFixed) - 20480) < 1024, `差值 ${without - withFixed}`)
})

test('逐层头数组但无 sliding_window_pattern：全部按全局层算', () => {
  const kv = kvBytesPerToken({
    blockCount: 4, headCountKvPerLayer: [8, 8, 8, 8],
    keyLength: 128, valueLength: 128, slidingWindow: 4096,
  })
  assert.equal(kv.fullLayers, 4)
  assert.equal(kv.windowLayers, 0)
  assert.equal(kv.bytesPerToken, 8 * 256 * 4 * 2)
})


test('11G 卡 + 这个模型：上限落在 175k~185k（实测 160k 满速 / 192k 溢出）', () => {
  const kv = kvBytesPerToken({ blockCount: 32, fullAttentionInterval: 4, headCountKv: 4, keyLength: 256, valueLength: 256 })
  const r = maxContextFor({ vramBytes: 11264 * 1024 ** 2, weightsBytes: 4.98 * 1024 ** 3, bytesPerToken: kv.bytesPerToken })
  assert.ok(r.maxContext > 175_000 && r.maxContext < 185_000, `实际算出 ${r.maxContext}`)
})

test('显存变大，上限按 KV 每 token 字节线性放大', () => {
  const args = { bytesPerToken: 32768, weightsBytes: 5 * 1024 ** 3 }
  const a = maxContextFor({ ...args, vramBytes: 11 * 1024 ** 3 }).maxContext
  const b = maxContextFor({ ...args, vramBytes: 22 * 1024 ** 3 }).maxContext
  // 多出 11 GiB = 每 token 32 KiB 能多装约 36 万 token（扣掉同一份 weighting）
  assert.ok(b - a > 300_000, `22G 应比 11G 多约 36 万，实际多 ${b - a}`)
})

// ── 静默失败必须抛 ──────────────────────────────────────────────────

test('漏传 bytesPerToken 抛错，不返回 0', () => {
  assert.throws(
    () => maxContextFor({ vramBytes: 11 * 1024 ** 3, weightsBytes: 5 * 1024 ** 3 }),
    /bytesPerToken/,
  )
})

test('漏传 vramBytes 抛错', () => {
  assert.throws(() => maxContextFor({ weightsBytes: 1, bytesPerToken: 1 }), /vramBytes/)
})

test('pickContext 空候选抛错，cap 为 0 抛错', () => {
  assert.throws(() => pickContext([], 1000), /候选/)
  assert.throws(() => pickContext([100], 0), /cap/)
})

// ── 选档位 ──────────────────────────────────────────────────────────

test('挑档位：只挑不超过上限里最大的那个', () => {
  const cands = [32768, 65536, 131072, 163840, 196608, 262144]
  assert.equal(pickContext(cands, 184320), 163840)
  assert.equal(pickContext(cands, 262144), 262144)
  assert.equal(pickContext(cands, 1000), 0, '全都超上限时返回 0，让调用方自己报"没有可用档位"')
})

// ── GGUF 解析 ───────────────────────────────────────────────────────

test('GGUF 元数据缓冲区要覆盖整个元数据区（千问系约 10 MiB，词表占九成）', { skip: !HAS_GGUF }, () => {
  const need = ggufMetaBufferBytes(GGUF, fs)
  assert.ok(need > 1_000_000, `千问系词表大，元数据区应远超 1 MiB，实际 ${need}`)
  assert.ok(need < 64 * 1024 * 1024, '不该整份读进来，元数据区远小于模型体量')
})

test('解析真实 GGUF：取出混合架构的 KV 形状', { skip: !HAS_GGUF }, () => {
  const need = ggufMetaBufferBytes(GGUF, fs)
  const buf = Buffer.alloc(need)
  const fd = fs.openSync(GGUF, 'r')
  const n = fs.readSync(fd, buf, 0, need, 0)
  fs.closeSync(fd)
  const meta = readGgufFacts(buf.subarray(0, n))
  assert.ok(meta, '解析应成功——读少了会返回 null（本库第一版就栽在这）')
  assert.equal(meta.arch, 'qwen35')
  assert.equal(meta.blockCount, 32)
  assert.equal(meta.headCountKv, 4)
  assert.equal(meta.keyLength, 256)
  assert.equal(meta.fullAttentionInterval, 4)
  assert.equal(meta.contextLength, 262144, '模型自报的训练上限')
})

test('只读前 1 KiB 会解析失败并返回 null，不抛', { skip: !HAS_GGUF }, () => {
  const buf = Buffer.alloc(1024)
  const fd = fs.openSync(GGUF, 'r')
  fs.readSync(fd, buf, 0, 1024, 0)
  fs.closeSync(fd)
  assert.equal(readGgufFacts(buf), null, '读不足要返回 null，让调用方按"未知"处理')
})

test('非 GGUF 文件返回 null 而不是崩', () => {
  assert.equal(readGgufFacts(Buffer.from('not a gguf file at all')), null)
})
