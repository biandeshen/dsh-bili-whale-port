/**
 * 本地模型上下文档位实测：给定一块卡，测出"还能满速往前推"的最大上下文。
 *
 *   node scripts/bench-local-context.mjs                       # 用当前活跃 provider 与机器自动判断
 *   node scripts/bench-local-context.mjs --ctx 40960,81920     # 只测这两档
 *   node scripts/bench-local-context.mjs --model <id> --keep   # 指定模型；测完不卸载
 *   node scripts/bench-local-context.mjs --dry                 # 只算预算，不动模型
 *
 * **为什么要有这个**：2026-11-21 我把 `maxTokens` 从 500000 砍到 12000，
 * 理由是"本地模型吃不下那么大的窗口"——纯猜，而且错了十倍。
 * 实测 160k 全在显存里、预填充 1800 tok/s；到 192k 才溢出到内存、掉到 43 tok/s。
 * 上下文能开多大是**显存账 + 实测**，两者都要：
 *   · 账（scripts/lib/kv-budget.mjs）给出上界，避免去试明显装不下的档位
 *   · 实测给出真值，因为"能加载"不等于"能跑"（192k 能加载，慢 40 倍）
 *
 * 判据：**同一段前缀**（默认 ~32k token）的预填充速度。掉到基线一成就判溢出。
 * 不用显存数字当判据——溢出时 nvidia-smi 看着也"快满了"，分不出来。
 *
 * ## KV 精度改变上限（2026-11-21 实测，2080 Ti 11G / Qwen3.5-9B Q4_K_S）
 *
 * LM Studio 的 per-model 加载配置里有 `llm.load.llama.kCacheQuantizationType` /
 * `vCacheQuantizationType`（q8_0）与 `llm.load.llama.flashAttention`。
 * 打开后 KV 减半，同一块卡能塞下的上下文翻倍——而且**更快**：
 *
 * | 配置 | 256k 预填充 | 128k 预填充 | 生成 |
 * |---|---|---|---|
 * | f16 KV，无 FA | 902s（36 tok/s，溢出） | 17.8s（1800 tok/s） | 30–34 tok/s |
 * | **q8 KV + FA** | **24.9s（1305 tok/s）** | **18.0s（1803 tok/s）** | **41.7 tok/s** |
 *
 * 所以"256k 跑不了"是 f16 KV 下的结论，不是这张卡的极限。**换 KV 精度先量再下结论。**
 * 但 256k 下生成掉到 7.4 tok/s（每步反量化），128k 是甜点：上下文翻倍、生成还更快。
 *
 * 本脚本**不改** per-model 配置——那是人在 LM Studio 里的选择。要对比就自己改前端再跑。
 *
 * 只读检查以外只做两件有副作用的操作：让 LM Studio 加载/卸载模型。
 */
import fs from 'node:fs'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { readGgufFacts, kvBytesPerToken, maxContextFor, pickContext, ggufMetaBufferBytes } from './lib/kv-budget.mjs'

const argv = process.argv.slice(2)
const argOf = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
const DRY = argv.includes('--dry')
const KEEP = argv.includes('--keep')
const BASE = process.env.LMS_BASE || 'http://127.0.0.1:1234'
const LMS = process.env.LMS_BIN || path.join(os.homedir(), '.lmstudio', 'bin', process.platform === 'win32' ? 'lms.exe' : 'lms')

/** 实测档位：从大到小试，第一个"满速"的就是答案。 */
const DEFAULT_CANDIDATES = [262144, 196608, 163840, 131072, 98304, 65536, 40960, 32768]
const ctxArg = argOf('--ctx')
const candidates = ctxArg
  ? ctxArg.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)
  : DEFAULT_CANDIDATES

/** 判定"溢出"的速度线：相对基线掉到 15% 以下就认为 KV 被换到了内存。 */
const SPILL_FRACTION = 0.15
/** 前缀长度约 32k token（与真实回合同量级），测预填充用。 */
const PREFIX_CHUNKS = 30

const log = (...a) => console.log(...a)
const fail = (msg) => { console.error('✗ ' + msg); process.exit(1) }

/** 从 LM Studio 原生 API 拿已加载/可加载的模型与它上报的训练上限。 */
async function listModels() {
  const r = await fetch(`${BASE}/api/v0/models`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) throw new Error(`GET /api/v0/models ${r.status}`)
  const j = await r.json()
  return (j.data ?? []).filter((m) => m.type === 'llm')
}

/**
 * 找模型文件（用于读 GGUF 元数据）。
 *
 * **不能只按 id 找**：LM Studio 允许给模型起任意 id，而机器上常有同源改名副本。
 * 2026-11-21 就踩到：id 叫 qwen3.5-9b-deepseek-v4-flash，按名字却匹配到另一个
 * 4.98 GiB 的同名派生模型，而真正加载的是 5.36 GiB 的 lmstudio-community 版，
 * 于是预算算出 184,320 而不是 175,104 —— 差 5%，还说得过去，但**依据是错的**。
 *
 * 现在用 API 给的三条线索（publisher / quantization / 上游 arch）排序打分，
 * 分最高的才算。拿不准就返回 null，宁可跳过预算步也不按猜的文件算。
 */
function ggufPathOf(modelId, hints = {}) {
  const roots = [
    process.env.LMSTUDIO_MODELS,
    path.join(os.homedir(), '.lmstudio', 'models'),
    path.join(os.homedir(), '.cache', 'lm-studio', 'models'),
    'M:/MyAI/huggingface/models',
  ].filter(Boolean)
  const key = modelId.split('/').pop().toLowerCase()
  const publisher = String(hints.publisher ?? '').toLowerCase()
  const quant = String(hints.quantization ?? '').toLowerCase()
  const found = []
  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    const stack = [root]
    let guard = 0
    while (stack.length && guard++ < 6000) {
      const dir = stack.pop()
      let entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
      for (const e of entries) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { stack.push(p); continue }
        if (!e.name.toLowerCase().endsWith('.gguf')) continue
        if (/mmproj/i.test(e.name)) continue // 视觉投影，不是主模型
        const lower = p.toLowerCase()
        const base = e.name.replace(/\.gguf$/i, '').toLowerCase()
        let score = 0
        if (base.includes(key) || key.includes(base)) score += 2
        else if (lower.includes(key.replace(/[^a-z0-9.]/g, ''))) score += 1
        if (publisher && lower.includes(publisher)) score += 3
        // 量化档名在不同发布者那里写法不同（Q4_K_S / q4_k_s / q4_k_m），统一成下划线比
        const norm = (s) => s.replace(/[^a-z0-9]/g, '')
        if (quant && norm(lower).includes(norm(quant))) score += 3
        if (score > 0) found.push({ p, score })
      }
    }
  }
  if (!found.length) return null
  found.sort((a, b) => b.score - a.score)
  // 并列最高分说明分不清：不猜
  if (found.length > 1 && found[0].score === found[1].score) return null
  return found[0].p
}

/** GPU 总显存（MiB）。拿不到就返回 null——预算步跳过，纯实测。 */
function vramMiB() {
  try {
    const out = execFileSync('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { encoding: 'utf8' })
    return Number(out.trim().split('\n')[0]) || null
  } catch { return null }
}

/** 当前已用显存（MiB）。 */
function vramUsedMiB() {
  try {
    const out = execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' })
    return Number(out.trim().split('\n')[0]) || null
  } catch { return null }
}

function lms(args, timeoutMs = 300000) {
  try {
    return execFileSync(LMS, args, { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    throw new Error(`lms ${args.join(' ')} 失败：${String(e?.stdout ?? '')}${String(e?.stderr ?? '')}`.slice(0, 400))
  }
}

async function unloadAll() {
  try { lms(['unload', '--all'], 120000) } catch { /* 没加载就无所谓 */ }
}

async function load(modelId, ctx) {
  // --parallel 1 是必须的：默认 4 路会把这个上下文切成每路 1/4，
  // 她同一时刻只有一个回合，要多路只是让每路变短。
  lms(['load', modelId, '-c', String(ctx), '--parallel', '1', '--gpu', 'max', '-y'], 600000)
}

/** 一段与现实同量级的前缀。用固定文本，保证各档位比较的是同一件事。 */
function longPrefix() {
  const filler = '这是一段用来占位的设定文本，描述一个住在海边的鲸鱼娘每天写歌、听雨、看弹幕的日常。'.repeat(40) + '\n'
  return filler.repeat(PREFIX_CHUNKS)
}

/**
 * 测一档：一次带 ~32k 前缀的请求，取预填充速度；再用一次短请求取纯生成速度。
 *
 * 为什么分两次：`/v1/chat/completions` 只给总耗时，而总耗时=预填充+生成。
 * 第一次实测里我把 `out/total` 当生成速度报出去，得到 1.4 tok/s 这种荒谬数字
 * （真实是 30 tok/s），因为 17 秒全是预填充、生成那 24 token 只占零头。
 * 分开测才各自准确；预填充速度仍是主判据（它最先暴露"KV 在内存里"）。
 *
 * 用 `/v1/chat/completions` 而不是 `/v1/responses`：前者超限回 400（可判），
 * 后者目前回 500（宿主判不出来，见任务 105）。这里测引擎，两条路同一个后端。
 */
async function probeOnce(modelId, timeoutMs = 1800000) {
  const post = async (body, ms) => {
    const t0 = Date.now()
    const r = await fetch(`${BASE}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelId, temperature: 0.3, ...body }),
      signal: AbortSignal.timeout(ms),
    })
    const elapsed = (Date.now() - t0) / 1000
    const text = await r.text()
    if (!r.ok) return { ok: false, status: r.status, elapsed, error: text.slice(0, 300) }
    const d = JSON.parse(text)
    const u = d.usage ?? {}
    return { ok: true, elapsed, inTok: Number(u.prompt_tokens) || 0, outTok: Number(u.completion_tokens) || 0 }
  }

  // ① 长前缀：预填充速度
  const long = await post({ messages: [{ role: 'user', content: longPrefix() + '\n\n一句话总结。' }], max_tokens: 24 }, timeoutMs)
  if (!long.ok) return long
  const prefill = long.inTok / Math.max(long.elapsed, 0.001)

  // ② 短请求：纯生成速度（预填充只有几十 token，可忽略）
  let gen = null
  const short = await post({ messages: [{ role: 'user', content: '用一句话介绍你自己。' }], max_tokens: 128 }, 600000)
  if (short.ok && short.outTok > 0) gen = short.outTok / Math.max(short.elapsed, 0.001)

  return { ok: true, elapsed: long.elapsed, inTok: long.inTok, prefill, gen }
}

async function main() {
  const models = await listModels()
  const want = argOf('--model')
  const modelId = want ?? models.find((m) => m.state === 'loaded')?.id
  if (!modelId) {
    fail([
      '没有已加载的模型，也没给 --model。',
      `可用：${models.map((m) => m.id).join(', ') || '（一个都没有）'}`,
      '先 lms load <model> 或者明确传 --model <id>。',
      '**不替你随便挑一个**：测出来的上限是给某个具体模型用的，挑错了就是假数据。',
    ].join('\n'))
  }
  const info = models.find((m) => m.id === modelId)
  log(`模型：${modelId}  训练上限 ${info?.max_context_length ?? '未知'}  ${info?.state ?? ''}`)

  // ── 预算（算上界，避免试明显装不下的档位） ──
  let cap = 0
  const gguf = ggufPathOf(modelId, { publisher: info?.publisher, quantization: info?.quantization })
  const vram = vramMiB()
  if (gguf && vram) {
    const need = ggufMetaBufferBytes(gguf, fs)
    const buf = Buffer.alloc(need)
    const fd = fs.openSync(gguf, 'r')
    const n = fs.readSync(fd, buf, 0, need, 0)
    fs.closeSync(fd)
    const meta = readGgufFacts(buf.subarray(0, n))
    if (meta) {
      const kv = kvBytesPerToken(meta)
      // 有些架构不报 KV 形状（LFM2.5 是 MoE+SSM，只有 head_count 没有 head_count_kv/
      // key_length）。这类模型预算没法算，就明说跳过、只做实测——别抛错，也别硬算个 0。
      if (kv.bytesPerToken > 0) {
        const budget = maxContextFor({ vramBytes: vram * 1024 ** 2, weightsBytes: fs.statSync(gguf).size, bytesPerToken: kv.bytesPerToken })
        cap = budget.maxContext
        log(`预算：权重 ${(fs.statSync(gguf).size / 1024 ** 3).toFixed(2)} GiB（${path.basename(gguf)}） · KV ${(kv.bytesPerToken / 1024).toFixed(0)} KiB/token · 全注意力层 ${kv.fullLayers}/${meta.blockCount} · 卡 ${vram} MiB → 估计上限 ${cap.toLocaleString()} tok`)
      } else {
        log(`预算：跳过——${meta.arch} 元数据没报 KV 形状（缺 head_count_kv / key_length），算不出上界，只做实测`)
      }
    }
  }
  if (!cap) log('预算：跳过（找不到 GGUF 或读不到显存），只做实测')

  const tryList = candidates.filter((c) => !cap || c <= cap || argv.includes('--over'))
  if (!tryList.length) fail(`预算上限 ${cap} 比所有候选都小；要强行试加 --over`)
  if (DRY) {
    log(`会试这些档位：${tryList.join(', ')}`)
    if (cap) log(`按实测档位挑的默认值：${pickContext(tryList, cap) || '无（候选都超上限）'}`)
    return
  }

  // ── 实测 ──
  const results = []
  let baseline = 0
  for (const ctx of tryList) {
    log(`\n── ${ctx.toLocaleString()} tok ──`)
    try {
      await unloadAll()
      const usedBefore = vramUsedMiB()
      await load(modelId, ctx)
      const usedAfter = vramUsedMiB()
      const delta = usedBefore !== null && usedAfter !== null ? usedAfter - usedBefore : null
      const t0 = Date.now()
      const r = await probeOnce(modelId)
      if (!r.ok) {
        log(`  请求失败 ${r.status}：${r.error}`)
        results.push({ ctx, ok: false, status: r.status })
        continue
      }
      if (!baseline) baseline = r.prefill
      const ratio = baseline > 0 ? r.prefill / baseline : 1
      const spilled = ratio < SPILL_FRACTION
      log(`  前缀 ${r.inTok} tok · 预填充 ${r.elapsed.toFixed(1)}s / ${r.prefill.toFixed(0)} tok/s · 生成 ${r.gen === null ? '?' : r.gen.toFixed(1)} tok/s`)
      log(`  显存增量 ${delta === null ? '未知' : delta + ' MiB'}${spilled ? '  ← 掉到基线一成，判溢出' : ''}`)
      results.push({ ctx, ok: true, prefill: r.prefill, gen: r.gen, ratio, delta, spilled })
    } catch (e) {
      log(`  加载/请求异常：${String(e?.message ?? e).slice(0, 300)}`)
      results.push({ ctx, ok: false, error: String(e?.message ?? e) })
    }
  }

  // ── 结论 ──
  const good = results.filter((r) => r.ok && !r.spilled).sort((a, b) => b.ctx - a.ctx)
  const best = good[0]
  log('\n══ 结论 ══')
  if (!best) {
    log('没有一档跑出满速——这块卡上这个模型可能太小，或某处配置不对（先看上面各档的显存增量）。')
  } else {
    log(`最大可满速上下文：${best.ctx.toLocaleString()} tok（预填充 ${best.prefill.toFixed(0)} tok/s）`)
    for (const r of results.filter((x) => x.ok && x.spilled)) {
      log(`  ${r.ctx.toLocaleString()} tok 仍能加载但溢出，速度只有 ${(r.ratio * 100).toFixed(0)}% —— 别当默认值`)
    }
    if (cap) log(`预算估计 ${cap.toLocaleString()} 与实测 ${best.ctx.toLocaleString()} ${Math.abs(cap - best.ctx) / best.ctx < 0.15 ? '吻合（差 <15%）' : '偏差较大，以实测为准'}`)
  }
  if (!KEEP) { await unloadAll(); log('已卸载模型（--keep 可保留）') }
}

main().catch((e) => fail(String(e?.message ?? e)))
