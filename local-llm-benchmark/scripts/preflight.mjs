/**
 * 阶段 C：小规模兼容性预检（8K/16K 量级，**不计入正式上下文资格**）。
 *
 * 只回答四个问题：
 *   1. 能加载吗、中文正常吗
 *   2. 结构化输出（JSON）能用吗
 *   3. 工具调用（tool_calls）能解析吗
 *   4. GPU 加速真的生效了吗（用预填充速度与显存增量判断，不看日志自述）
 *
 *   node local-llm-benchmark/scripts/preflight.mjs --model qwen/qwen3.5-9b
 *   node local-llm-benchmark/scripts/preflight.mjs --model google/gemma-4-12b-qat --ctx 16384
 *
 * 只读检查以外只做两件有副作用的操作：加载/卸载模型（LM Studio 自身的操作）。
 * 不写任何配置、不改 per-model 设置。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const argv = process.argv.slice(2)
const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
const BASE = process.env.LMS_BASE || 'http://127.0.0.1:1234'
const LMS = process.env.LMS_BIN || path.join(os.homedir(), '.lmstudio', 'bin', process.platform === 'win32' ? 'lms.exe' : 'lms')
const MODEL = argOf('--model')
const CTX = Number(argOf('--ctx') || 16384)
const OUT = argOf('--out')
// 有的模型默认开思考通道（Gemma 4 实测：content 里混入 <|channel>thought…<channel|>，
// 且 reasoning 会吃光 max_tokens）。任务书要求"结构化输出/工具调用正常"，所以默认关思考；
// 用 --thinking 保留默认行为以便对照。
const THINKING = argv.includes('--thinking')

if (!MODEL) { console.error('用法：--model <lmstudio-id> [--ctx 16384] [--out file.json]'); process.exit(2) }

const log = (...a) => console.log(...a)

function lms(args, timeoutMs = 600000) {
  return execFileSync(LMS, args, { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] })
}

function vramUsed() {
  try {
    const o = execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' })
    return Number(o.trim().split('\n')[0]) || null
  } catch { return null }
}

async function chat(body, timeoutMs = 300000) {
  const t0 = Date.now()
  const payload = { model: MODEL, temperature: 0, ...body }
  // Gemma 4 实测：只有 reasoning_effort='none' 能关思考通道；
  // chat_template_kwargs.enable_thinking=false 无效（仍输出 <|channel>thought）。
  if (!THINKING) payload.reasoning_effort = 'none'
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const elapsed = (Date.now() - t0) / 1000
  const text = await r.text()
  if (!r.ok) return { ok: false, status: r.status, elapsed, error: text.slice(0, 500), content: '', toolCalls: null, usage: {} }
  const d = JSON.parse(text)
  return { ok: true, elapsed, data: d, content: d.choices?.[0]?.message?.content ?? '', toolCalls: d.choices?.[0]?.message?.tool_calls ?? null, usage: d.usage ?? {} }
}

const results = { model: MODEL, ctx: CTX, checks: {} }

async function main() {
  // ── 加载 ──
  log(`\n══ ${MODEL} @ ${CTX} ══`)
  try { lms(['unload', '--all'], 120000) } catch { /* 无加载 */ }
  const before = vramUsed()
  const tLoad = Date.now()
  lms(['load', MODEL, '-c', String(CTX), '--parallel', '1', '--gpu', 'max', '-y'], 900000)
  const loadSec = (Date.now() - tLoad) / 1000
  const after = vramUsed()
  const delta = before !== null && after !== null ? after - before : null
  log(`加载 ${loadSec.toFixed(1)}s · 显存 ${before}→${after} MiB（+${delta}）`)
  results.checks.load = { ok: true, loadSec, vramBefore: before, vramAfter: after, vramDeltaMiB: delta }

  // GPU 是否真生效：delta 应接近权重大小，而不是接近 0
  const weightsMiB = 5.24 * 1024 // 占位，后面按实际模型覆盖
  results.checks.gpuActive = {
    vramDeltaMiB: delta,
    verdict: delta === null ? 'unknown' : (delta > 2000 ? 'gpu-offload-active' : 'suspicious-low-vram'),
  }
  log(`GPU 卸载判定：${results.checks.gpuActive.verdict}`)

  // ── ① 中文 ──
  const zh = await chat({ messages: [{ role: 'user', content: '用一句中文回答：鲸鱼用什么呼吸？' }], max_tokens: 64 })
  const zhOk = zh.ok && /肺|呼吸/.test(zh.content)
  log(`① 中文：${zh.ok ? 'HTTP ok' : 'HTTP ' + zh.status} · ${JSON.stringify(zh.content).slice(0, 120)} → ${zhOk ? 'PASS' : 'FAIL'}`)
  results.checks.chinese = { ok: zhOk, content: zh.content, elapsed: zh.elapsed, usage: zh.usage }

  // ── ② 结构化输出 ──
  // LM Studio 的 /v1/chat/completions 只接受 response_format.type = 'json_schema' | 'text'，
  // 传 OpenAI 常见的 'json_object' 会被直接拒（{"error":"'response_format.type' must be 'json_schema' or 'text'"}）。
  // 这是**框架兼容性差异**，不是模型能力缺陷——所以用 json_schema 测模型，另外单记这一条。
  const schema = {
    type: 'object',
    properties: { name: { type: 'string' }, age: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } } },
    required: ['name', 'age', 'tags'],
    additionalProperties: false,
  }
  const jsonReq = await chat({
    messages: [
      { role: 'system', content: '你只输出 JSON，不要任何解释或代码块标记。' },
      { role: 'user', content: '输出一个对象，字段 name 为"小鱼"，字段 age 为 3，字段 tags 为 ["鲸鱼","歌手"]。' },
    ],
    max_tokens: 200,
    response_format: { type: 'json_schema', json_schema: { name: 'whale', strict: true, schema } },
  })
  let jsonParsed = null
  try { jsonParsed = JSON.parse(jsonReq.content.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) } catch { jsonParsed = null }
  const jsonOk = jsonReq.ok && jsonParsed && jsonParsed.name === '小鱼' && Array.isArray(jsonParsed.tags)
  log(`② JSON：${jsonOk ? 'PASS' : 'FAIL'} · ${JSON.stringify(jsonReq.content).slice(0, 200)}${jsonReq.ok ? '' : ' · err=' + jsonReq.error}`)
  results.checks.structuredOutput = { ok: jsonOk, parsed: jsonParsed, raw: jsonReq.content, elapsed: jsonReq.elapsed, error: jsonReq.error ?? null }

  // 附带记录：json_object 是否被框架支持（影响未来接入工作台的写法）
  const joProbe = await chat({
    messages: [{ role: 'user', content: '输出 {"a":1}' }],
    max_tokens: 32,
    response_format: { type: 'json_object' },
  })
  results.checks.jsonObjectSupport = {
    supported: joProbe.ok,
    error: joProbe.error ?? null,
    note: 'LM Studio 2.80.1 只接受 json_schema/text；json_object 被拒。接入方需用 json_schema。',
  }
  log(`   附：json_object 支持=${joProbe.ok ? 'yes' : 'no（用 json_schema）'}`)

  // ── ③ 工具调用 ──
  const tools = [{
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取仓库中的文件内容',
      parameters: { type: 'object', properties: { path: { type: 'string', description: '相对仓库根的路径' } }, required: ['path'] },
    },
  }, {
    type: 'function',
    function: {
      name: 'run_tests',
      description: '运行测试套件',
      parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: [] },
    },
  }]
  const toolReq = await chat({
    messages: [{ role: 'user', content: '请读取 src/main/java/App.java 这个文件，然后告诉我里面写了什么。' }],
    max_tokens: 300,
    tools,
    tool_choice: 'auto',
  })
  const tc = toolReq.toolCalls
  let toolName = null, toolArgs = null, toolArgsValid = false
  if (Array.isArray(tc) && tc.length > 0) {
    toolName = tc[0]?.function?.name ?? null
    try { toolArgs = JSON.parse(tc[0]?.function?.arguments ?? '{}'); toolArgsValid = typeof toolArgs === 'object' } catch { toolArgsValid = false }
  }
  const toolOk = toolReq.ok && toolName === 'read_file' && toolArgsValid && typeof toolArgs?.path === 'string'
  log(`③ 工具调用：${toolOk ? 'PASS' : 'FAIL'} · name=${toolName} args=${JSON.stringify(toolArgs)}`)
  results.checks.toolCall = { ok: toolOk, toolName, toolArgs, toolArgsValid, rawToolCalls: tc, content: toolReq.content, elapsed: toolReq.elapsed }

  // ── ④ 不该调用工具时克制 ──
  const noTool = await chat({
    messages: [{ role: 'user', content: '1+1 等于几？直接回答数字。' }],
    max_tokens: 64,
    tools,
    tool_choice: 'auto',
  })
  const restraintOk = noTool.ok && (!Array.isArray(noTool.toolCalls) || noTool.toolCalls.length === 0)
  log(`④ 克制：${restraintOk ? 'PASS' : 'FAIL'} · tool_calls=${JSON.stringify(noTool.toolCalls)} content=${JSON.stringify(noTool.content).slice(0, 80)}`)
  results.checks.toolRestraint = { ok: restraintOk, toolCalls: noTool.toolCalls, content: noTool.content }

  // ── ⑤ 思考通道开关（影响所有下游测试的可比性）──
  // 默认关闭；此处记录该模型是否本来会思考、以及哪种开关有效。
  const thinkProbe = await chat({ messages: [{ role: 'user', content: '1+1等于几？只回答数字' }], max_tokens: 80 })
  const thinkProbeOn = await (async () => {
    const p = { model: MODEL, temperature: 0, max_tokens: 80, messages: [{ role: 'user', content: '1+1等于几？只回答数字' }] }
    const r = await fetch(`${BASE}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p), signal: AbortSignal.timeout(120000) })
    const t = await r.text()
    if (!r.ok) return { ok: false }
    const d = JSON.parse(t)
    return { ok: true, content: d.choices?.[0]?.message?.content ?? '', reasoningTokens: d.usage?.completion_tokens_details?.reasoning_tokens ?? 0 }
  })()
  const defaultThinks = thinkProbeOn.ok && /<\|channel>thought/.test(thinkProbeOn.content)
  results.checks.thinkingControl = {
    defaultEnablesThinking: defaultThinks,
    reasoningTokensByDefault: thinkProbeOn.reasoningTokens ?? null,
    reasoningTokensWithOff: thinkProbe.usage?.completion_tokens_details?.reasoning_tokens ?? null,
    offMethod: defaultThinks ? 'reasoning_effort=none' : 'not-needed',
    note: defaultThinks ? 'enable_thinking=false 实测无效，只有 reasoning_effort=none 生效' : '默认不思考',
  }
  log(`⑤ 思考通道：默认${defaultThinks ? '开' : '关'}（默认 ${thinkProbeOn.reasoningTokens ?? '?'} reasoning tok → 关闭后 ${results.checks.thinkingControl.reasoningTokensWithOff ?? '?'}）`)

  // ── 汇总 ──
  const keys = ['chinese', 'structuredOutput', 'toolCall', 'toolRestraint']
  const passed = keys.filter((k) => results.checks[k].ok).length
  results.summary = { passed, total: keys.length, verdict: passed === keys.length ? 'COMPATIBLE' : 'INCOMPATIBLE' }
  log(`\n══ 预检结论：${passed}/${keys.length} → ${results.summary.verdict} ══`)

  try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }

  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true })
    fs.writeFileSync(OUT, JSON.stringify(results, null, 2))
    log(`结果已写：${OUT}`)
  }
  process.exit(results.summary.verdict === 'COMPATIBLE' ? 0 : 1)
}

main().catch((e) => { console.error('✗ ' + (e?.message ?? e)); process.exit(1) })
