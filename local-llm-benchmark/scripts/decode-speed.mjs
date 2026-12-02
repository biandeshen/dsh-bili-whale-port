/**
 * 单一指标：主力上下文档的纯解码速度（tok/s）。
 *
 * 为什么单独测：LM Studio 日志里的 `eval time` 同时混入 prefill 与 decode，
 * 且短输出（2–9 token）会被首 token 延迟主导，中位数完全不能代表解码速度。
 * BMS 的 E2「解码速度」需要的是"稳定生成阶段的 tok/s"，必须用长输出、干净测。
 *
 *   node local-llm-benchmark/scripts/decode-speed.mjs --model qwen/qwen3.5-9b --ctx 65536
 *
 * 口径：
 *   · 冷加载，ctx 与主档一致
 *   · 先发一次短请求预热（不计时），确保模型不在冷启动路径
 *   · 正式请求：固定 prompt，要求生成 512 token
 *   · decodeTps = (completion_tokens - 1) / (总耗时 - 首token耗时)
 *     首 token 耗时用 stream 的首 chunk 时间近似；非流式则退化为
 *     decodeTps = completion_tokens / 总耗时 并标注 approximation
 *   · 重复 3 次取中位数
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const argv = process.argv.slice(2)
const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
const BASE = process.env.LMS_BASE || 'http://127.0.0.1:1234'
const LMS = process.env.LMS_BIN || path.join(os.homedir(), '.lmstudio', 'bin', process.platform === 'win32' ? 'lms.exe' : 'lms')
const MODEL = argOf('--model')
const CTX = Number(argOf('--ctx') || 65536)
const OUT = argOf('--out')
const RUNS = Number(argOf('--runs') || 3)
const GEN = Number(argOf('--tokens') || 512)
const THINK = argv.includes('--thinking')

if (!MODEL) { console.error('用法：--model <id> [--ctx 65536] [--runs 3] [--out file.json]'); process.exit(2) }

const log = (...a) => console.log(...a)
const lms = (args, t = 900000) => execFileSync(LMS, args, { encoding: 'utf8', timeout: t, stdio: ['ignore', 'pipe', 'pipe'] })

/** 流式请求：拿到首 token 时间与总耗时，分离 TTFT 与 decode。 */
async function timedStream(messages, maxTokens) {
  const payload = { model: MODEL, temperature: 0, messages, max_tokens: maxTokens, stream: true }
  if (!THINK) payload.reasoning_effort = 'none'
  const t0 = Date.now()
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(600000),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`)
  let ttftMs = null
  let completionTokens = 0
  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines) {
      const s = line.trim()
      if (!s.startsWith('data: ')) continue
      const data = s.slice(6)
      if (data === '[DONE]') continue
      let j
      try { j = JSON.parse(data) } catch { continue }
      if (ttftMs === null && j.choices?.[0]?.delta?.content) ttftMs = Date.now() - t0
      if (j.usage?.completion_tokens) completionTokens = j.usage.completion_tokens
      // 有的实现不在流内给 usage，则按 chunk 计数
      if (!j.usage && j.choices?.[0]?.delta?.content) completionTokens++
    }
  }
  const totalMs = Date.now() - t0
  if (ttftMs === null) ttftMs = totalMs
  const decodeMs = Math.max(totalMs - ttftMs, 1)
  const decoded = Math.max(completionTokens - 1, 1)
  return { ttftMs, totalMs, completionTokens, decodeTps: Math.round((decoded / decodeMs) * 1000 * 100) / 100, approx: false }
}

async function main() {
  log(`\n══ 解码速度：${MODEL} @ ctx=${CTX} · ${RUNS} 次 × ${GEN} tok ══`)
  try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }
  lms(['load', MODEL, '-c', String(CTX), '--parallel', '1', '--gpu', 'max', '-y'], 900000)

  // 预热：让模型离开冷启动路径（含一次短生成）
  await timedStream([{ role: 'user', content: '请用一句话介绍你自己。' }], 32)

  const prompt = '请写一段约 400 字的说明文，主题是「为什么海豚是哺乳动物」，要求条理清晰、分点论述。'
  const runs = []
  for (let i = 0; i < RUNS; i++) {
    const r = await timedStream([{ role: 'user', content: prompt }], GEN)
    runs.push(r)
    log(`  第 ${i + 1} 次：TTFT ${r.ttftMs}ms · 总 ${r.totalMs}ms · ${r.completionTokens} tok · ${r.decodeTps} tok/s`)
  }
  const sortable = [...runs].map((r) => r.decodeTps).sort((a, b) => a - b)
  const median = sortable[Math.floor(sortable.length / 2)]

  const result = {
    model: MODEL,
    ctx: CTX,
    genTokensRequested: GEN,
    runs,
    decodeTpsMedian: median,
    decodeTpsMin: sortable[0],
    decodeTpsMax: sortable[sortable.length - 1],
    method: 'streaming TTFT 分离；decode = (completion_tokens-1)/(total-TTFT)；中位数',
    thinkingDisabled: !THINK,
    measuredAt: new Date().toISOString(),
  }
  log(`\n══ 解码速度中位数：${median} tok/s（${sortable[0]}–${sortable[sortable.length - 1]}）══`)
  try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }
  if (OUT) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(result, null, 2)); log(`结果已写：${OUT}`) }
}

main().catch((e) => { console.error('✗ ' + (e?.message ?? e)); process.exit(1) })
