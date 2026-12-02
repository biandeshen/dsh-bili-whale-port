/**
 * 从 LM Studio server-logs 提取真实运行记录。
 *
 * 只读：不碰模型、不改配置。
 * 输出：每个模型的加载配置、prefill/decode 速度、上下文、KV 配置、时间戳。
 *
 *   node local-llm-benchmark/scripts/extract-logs.mjs
 *   node local-llm-benchmark/scripts/extract-logs.mjs --since 2026-11-15 --out logs/extracted.json
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const argv = process.argv.slice(2)
const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
const LOGDIR = process.env.LMS_LOGDIR || path.join(os.homedir(), '.lmstudio', 'server-logs')
const SINCE = argOf('--since') || '2026-11-15'
const OUT = argOf('--out')

function listLogs() {
  const out = []
  const walk = (d) => {
    let es
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!e.name.endsWith('.log')) continue
      // 目录名形如 2026-11，文件名形如 2026-11-22.1.log
      const m = e.name.match(/(\d{4}-\d{2}-\d{2})/)
      if (!m || m[1] < SINCE) continue
      out.push({ p, date: m[1], size: fs.statSync(p).size })
    }
  }
  walk(LOGDIR)
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.p.localeCompare(b.p))
}

/** 解析一行 print_timing。 */
function parseTiming(line) {
  const t = line.match(/print_timing: id\s+(\d+) \| task\s+(\d+) \| prompt eval time =\s+([\d.]+) ms \/ \s*(\d+) tokens \(.*?([\d.]+) tokens per second\)/)
  if (t) return { kind: 'prompt', slot: +t[1], task: +t[2], ms: +t[3], tokens: +t[4], tokPerSec: +t[5] }
  const e = line.match(/print_timing: id\s+(\d+) \| task\s+(\d+) \|\s+eval time =\s+([\d.]+) ms \/ \s*(\d+) tokens \(.*?([\d.]+) tokens per second\)/)
  if (e) return { kind: 'eval', slot: +e[1], task: +e[2], ms: +e[3], tokens: +e[4], tokPerSec: +e[5] }
  return null
}

/** 解析模型加载行。LM Studio 实际格式：
 *  `srv    load_model: initializing, n_slots = 1, n_ctx_slot = 65536, kv_unified = 'true'`
 *  以及 `common_fit_params: failed to fit params to free device memory: n_gpu_layers already set by user to 999999`
 */
function parseLoad(line) {
  const m = line.match(/load_model: initializing,\s*n_slots\s*=\s*(\d+),\s*n_ctx_slot\s*=\s*(\d+)/)
  if (m) return { nSeqMax: +m[1], nCtx: +m[2] }
  const g = line.match(/n_gpu_layers already set by user to\s*(\d+)/)
  if (g) return { nGpuLayers: +g[1] }
  return null
}

/** 从日志里认出正在加载/使用的模型名（优先完整 .gguf 路径）。 */
function parseModelName(line) {
  // 优先抓完整路径
  const full = line.match(/([A-Za-z]:[\\/][^\s'"]*?\.gguf)/)
  if (full) return full[1].replace(/\\\\/g, '\\')
  const base = line.match(/([A-Za-z0-9_.\-]+\.gguf)/)
  if (base) return base[1]
  const m1 = line.match(/model loaded[:\s]+['"]?([^\s'"]+)/i)
  if (m1) return m1[1]
  return null
}

const logs = listLogs()
const records = []
let cur = null
/** 最近一次看到的 ctx 配置；timing 行本身不带 ctx，只能归属到最近一次 load。 */
let lastCtx = null
let lastSeq = null

for (const log of logs) {
  const text = fs.readFileSync(log.p, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue

    const load = parseLoad(line)
    if (load) {
      if (load.nCtx !== undefined) { lastCtx = load.nCtx; lastSeq = load.nSeqMax ?? null }
      if (load.nGpuLayers !== undefined && cur) cur.load = { ...(cur.load ?? {}), nGpuLayers: load.nGpuLayers }
      continue
    }

    // 模型名在任何行都可能出现，持续更新当前记录
    const mn = parseModelName(line)
    if (mn && !/mmproj|prompt_cache|projector|token2wav|tts-|hifigan|flow_/.test(mn)) {
      if (cur && cur.model && cur.model !== mn) { records.push(cur); cur = null }
      if (!cur) cur = { file: path.basename(log.p), date: log.date, model: mn, load: { nCtx: lastCtx, nSeqMax: lastSeq }, prompt: [], eval: [], ts: null }
      else cur.model = mn
    }

    const ts = line.match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]/)
    if (ts && cur) cur.ts = ts[1]

    const t = parseTiming(line)
    if (t) {
      if (!cur) cur = { file: path.basename(log.p), date: log.date, model: null, load: { nCtx: lastCtx, nSeqMax: lastSeq }, prompt: [], eval: [], ts: null }
      if (!cur.load) cur.load = { nCtx: lastCtx, nSeqMax: lastSeq }
      ;(t.kind === 'prompt' ? cur.prompt : cur.eval).push({ ms: t.ms, tokens: t.tokens, tokPerSec: t.tokPerSec, task: t.task, ctxAtTime: lastCtx })
    }
  }
}
if (cur) records.push(cur)

// 汇总：按 (模型基名, **该次运行时的 ctx**) 分组。
// 不能用记录级 ctx——同一条记录会跨多次 load，导致 121K 输入被算进 64K 组。
const baseName = (p) => p ? path.basename(String(p).replace(/\\\\/g, '\\')) : 'unknown'
const groups = new Map()
const bump = (key, model, modelPath, ctx, date, kind, item) => {
  if (!groups.has(key)) groups.set(key, { model, modelPath, nCtx: ctx, promptRuns: [], evalRuns: [], dates: new Set() })
  const g = groups.get(key)
  g.dates.add(date)
  ;(kind === 'prompt' ? g.promptRuns : g.evalRuns).push({ ...item, date })
}
for (const r of records) {
  for (const p of r.prompt) {
    const ctx = p.ctxAtTime ?? r.load?.nCtx ?? null
    bump(`${baseName(r.model)}|${ctx ?? '?'}`, baseName(r.model), r.model, ctx, r.date, 'prompt', p)
  }
  for (const e of r.eval) {
    const ctx = e.ctxAtTime ?? r.load?.nCtx ?? null
    bump(`${baseName(r.model)}|${ctx ?? '?'}`, baseName(r.model), r.model, ctx, r.date, 'eval', e)
  }
}

const summary = [...groups.values()].map((g) => {
  const p = g.promptRuns
  const e = g.evalRuns
  const stat = (arr, f) => {
    if (!arr.length) return null
    const v = arr.map(f).filter((x) => Number.isFinite(x) && x > 0)
    if (!v.length) return null
    v.sort((a, b) => a - b)
    return { n: v.length, min: v[0], median: v[Math.floor(v.length / 2)], max: v[v.length - 1] }
  }
  return {
    model: g.model, nCtx: g.nCtx, nGpuLayers: g.nGpuLayers, nSeqMax: g.nSeqMax,
    dates: [...g.dates].sort(),
    promptRuns: p.length, evalRuns: e.length,
    promptTokPerSec: stat(p, (x) => x.tokPerSec),
    evalTokPerSec: stat(e, (x) => x.tokPerSec),
    promptTokens: stat(p, (x) => x.tokens),
    maxPromptTokens: p.length ? Math.max(...p.map((x) => x.tokens)) : null,
    maxPromptMs: p.length ? Math.max(...p.map((x) => x.ms)) : null,
  }
}).sort((a, b) => (b.maxPromptTokens ?? 0) - (a.maxPromptTokens ?? 0))

const result = { generatedAt: new Date().toISOString(), logDir: LOGDIR, since: SINCE, logFiles: logs.map((l) => ({ file: path.basename(l.p), date: l.date, size: l.size })), groups: summary, rawRecordCount: records.length }
console.log(JSON.stringify(summary, null, 2))
if (OUT) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2))
  console.log(`\n已写 ${OUT}`)
}
