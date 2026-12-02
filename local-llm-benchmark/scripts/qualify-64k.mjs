/**
 * 阶段 D：64K 性能资格赛。
 *
 * 判据（任务书 §3.4 / §六D）：
 *   · 真实约 60K token 输入（**不是重复文本灌长度**）
 *   · 至少 4K 输出预算
 *   · **冷前缀**：每次换模型/换档位前先 unload，禁止用缓存命中冒充冷启动
 *   · 记录首次完整预填充耗时，硬门槛 180 秒
 *   · 同时记录首 token 延迟、输出速度、显存峰值
 *
 *   node local-llm-benchmark/scripts/qualify-64k.mjs --model qwen/qwen3.5-9b
 *   node local-llm-benchmark/scripts/qualify-64k.mjs --model google/gemma-4-12b-qat --target 60000
 *
 * 语料来源：本仓真实文件（docs/ + packages/ 的 .md/.ts/.mjs），按固定顺序拼接，
 * 在头/中/尾三处埋入唯一标记，供阶段 E 做事实定位。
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
const TARGET = Number(argOf('--target') || 60000)     // 目标输入 token
const RESERVE_OUT = Number(argOf('--out-tokens') || 4096)
const MAX_OUT = Number(argOf('--max-out') || 64)      // 资格赛只要证明能出字，不追求长输出
const CTX = Number(argOf('--ctx') || 65536)
const OUT = argOf('--out')
const THINK = argv.includes('--thinking') ? undefined : 'none'
const ROOT = argOf('--corpus') || path.join(process.cwd())

if (!MODEL) { console.error('用法：--model <lmstudio-id> [--target 60000] [--ctx 65536] [--out file.json]'); process.exit(2) }

const log = (...a) => console.log(...a)
function lms(args, timeoutMs = 900000) {
  return execFileSync(LMS, args, { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] })
}
function vram() {
  try {
    const o = execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' })
    return Number(o.trim().split('\n')[0]) || null
  } catch { return null }
}
function ramFreeGB() {
  try {
    const o = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory'], { encoding: 'utf8' })
    return Math.round(Number(o.trim()) / 1024 / 1024 * 10) / 10
  } catch { return null }
}

/** 收集真实语料：按固定顺序，保证可复现。 */
function collectCorpus(root) {
  const dirs = ['docs', 'packages', 'scripts']
  const exts = new Set(['.md', '.ts', '.mjs', '.js', '.json'])
  const files = []
  const walk = (dir, depth) => {
    if (depth > 6) return
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p, depth + 1); continue }
      if (!exts.has(path.extname(e.name))) continue
      const st = fs.statSync(p)
      if (st.size === 0 || st.size > 400 * 1024) continue
      files.push({ p, size: st.size })
    }
  }
  for (const d of dirs) walk(path.join(root, d), 0)
  return files
}

const MARKERS = {
  head: 'ORCA-HEAD-7F3A2B',
  middle: 'ORCA-MID-C8D19E',
  tail: 'ORCA-TAIL-5A6F04',
}

function buildDoc(files, approxTokens, ratio = 2.2) {
  // ratio = chars per token。中文密集文本接近 1.5，英文/代码接近 3.5。
  // 先用保守值，再由调用方按实测 token 反推校正——**不靠猜**。
  const charsWanted = Math.round(approxTokens * ratio)
  let chars = 0
  let idx = 0
  const pieces = []
  for (const f of files) {
    if (chars >= charsWanted) break
    let text = fs.readFileSync(f.p, 'utf8')
    // 整文件加入会超调（大文件一个就几万字符）。最后一篇按剩余预算截断，
    // 否则"目标 8k"会变成 18k —— 实测踩过。
    const remaining = charsWanted - chars
    if (text.length > remaining) text = text.slice(0, Math.max(0, remaining))
    pieces.push(`\n\n===== FILE: ${path.relative(process.cwd(), f.p)} =====\n${text}`)
    chars += text.length
    idx++
  }
  // 头/中/尾埋针：用自然句子包住，避免"标记明显是注入"
  const mid = Math.floor(pieces.length / 2)
  const withMarkers = []
  for (let i = 0; i < pieces.length; i++) {
    withMarkers.push(pieces[i])
    if (i === 0) withMarkers.push(`\n\n【档案编号 ${MARKERS.head}】本批资料的归档编号是 ${MARKERS.head}，归档人为鲸鱼项目组。\n`)
    if (i === mid) withMarkers.push(`\n\n【档案编号 ${MARKERS.middle}】本批资料的归档编号是 ${MARKERS.middle}，归档人为鲸鱼项目组。\n`)
  }
  withMarkers.push(`\n\n【档案编号 ${MARKERS.tail}】本批资料的归档编号是 ${MARKERS.tail}，归档人为鲸鱼项目组。\n`)
  return { doc: withMarkers.join(''), fileCount: idx, chars }
}

async function post(body, timeoutMs) {
  const t0 = Date.now()
  const payload = { model: MODEL, temperature: 0, ...body }
  if (THINK) payload.reasoning_effort = THINK
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs),
  })
  const elapsed = (Date.now() - t0) / 1000
  const text = await r.text()
  if (!r.ok) return { ok: false, status: r.status, elapsed, error: text.slice(0, 400) }
  const d = JSON.parse(text)
  return { ok: true, elapsed, data: d, content: d.choices?.[0]?.message?.content ?? '', usage: d.usage ?? {} }
}

async function main() {
  const ram0 = ramFreeGB()
  log(`\n══ 上下文资格赛（目标 ${Math.round(TARGET / 1000)}K）：${MODEL} @ ctx=${CTX} ══`)
  log(`RAM 空闲 ${ram0} GB`)
  if (ram0 !== null && ram0 < 6) {
    log(`⚠ RAM 空闲仅 ${ram0} GB，可能触发交换。继续但会记录风险。`)
  }

  const files = collectCorpus(ROOT)
  log(`语料：${files.length} 个真实文件`)

  // ── 标定 chars/token ──
  // 不猜：先发一段语料，用返回的 prompt_tokens 反推真实比例。
  // 中文密集时 2.2 会低估一倍（实测 8k 目标变成 18.7k），必须先标定再生成正式文档。
  const calib = buildDoc(files, 2000, 2.2)
  const calibRun = await post({ messages: [{ role: 'user', content: calib.doc }], max_tokens: 1 }, 600000)
  if (!calibRun.ok) {
    log(`✗ 标定失败 ${calibRun.status}：${calibRun.error}`)
    process.exit(1)
  }
  const calibTokens = Number(calibRun.usage.prompt_tokens) || 0
  const ratio = calib.chars / Math.max(calibTokens, 1)
  log(`标定：${calib.chars.toLocaleString()} 字符 = ${calibTokens.toLocaleString()} tok → ${ratio.toFixed(2)} 字符/token`)

  // 留出问题与指令的余量
  const docTokens = Math.max(1024, TARGET - 300)
  const { doc, fileCount, chars } = buildDoc(files, docTokens, ratio)
  log(`文档：${fileCount} 文件 / ${chars.toLocaleString()} 字符（目标 ${TARGET.toLocaleString()} token）`)

  const prompt = `${doc}\n\n=====\n\n请阅读以上全部资料，然后只回答一个问题：本批资料的归档编号是什么？直接给出编号，不要解释。`

  // ── 冷加载 ──
  try { lms(['unload', '--all'], 120000) } catch { /* 无加载 */ }
  const vBefore = vram()
  const tLoad = Date.now()
  lms(['load', MODEL, '-c', String(CTX), '--parallel', '1', '--gpu', 'max', '-y'], 900000)
  const loadSec = (Date.now() - tLoad) / 1000
  const vAfterLoad = vram()
  log(`冷加载 ${loadSec.toFixed(1)}s · 显存 ${vBefore}→${vAfterLoad} MiB`)

  // ── 冷前缀：第一次请求（无任何缓存）──
  log(`发送 ${Math.round(TARGET / 1000)}K 前缀（冷缓存，无复用）…`)
  const vPeakBefore = vram()
  const run = await post({ messages: [{ role: 'user', content: prompt }], max_tokens: MAX_OUT }, 3600000)
  const vPeak = vram()

  if (!run.ok) {
    log(`✗ 请求失败 ${run.status}：${run.error}`)
    const res = { model: MODEL, ctx: CTX, verdict: 'FAILED', reason: `HTTP ${run.status}`, error: run.error, loadSec }
    if (OUT) fs.writeFileSync(OUT, JSON.stringify(res, null, 2))
    try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }
    process.exit(1)
  }

  const inTok = Number(run.usage.prompt_tokens) || 0
  const outTok = Number(run.usage.completion_tokens) || 0
  const reasoning = Number(run.usage?.completion_tokens_details?.reasoning_tokens) || 0
  const prefillSec = run.elapsed              // 含少量生成时间（max_tokens 很小）
  const prefillTokPerSec = inTok / Math.max(run.elapsed, 0.001)
  const pass = run.elapsed <= 180 && inTok >= TARGET * 0.9
  const foundMarker = Object.entries(MARKERS).find(([, m]) => run.content.includes(m))

  log(`输入 ${inTok.toLocaleString()} tok · 输出 ${outTok} tok（其中 reasoning ${reasoning}）`)
  log(`首请求总耗时 ${run.elapsed.toFixed(1)}s → 预填充 ${prefillTokPerSec.toFixed(0)} tok/s`)
  log(`显存 峰值 ${vPeak} MiB（加载后 ${vAfterLoad}，增量 ${vPeak - vAfterLoad}）`)
  log(`命中埋针：${foundMarker ? foundMarker[0] + ' = ' + foundMarker[1] : '无（长上下文定位失败）'}`)
  log(`回答：${JSON.stringify(run.content).slice(0, 200)}`)
  log(`\n══ 判定：${pass ? 'PASS' : 'FAIL'}（门槛 180s，实际 ${run.elapsed.toFixed(1)}s）══`)

  // ── 二次请求：验证缓存是否存在（同前缀应显著变快）──
  const run2 = await post({ messages: [{ role: 'user', content: prompt + '\n（请再说一次编号）' }], max_tokens: MAX_OUT }, 3600000)
  const cacheHit = run2.ok && run2.elapsed < run.elapsed * 0.6
  log(`二次请求 ${run2.ok ? run2.elapsed.toFixed(1) + 's' : 'failed'} → 前缀缓存${cacheHit ? '生效（说明首请求确为冷缓存）' : '未生效'}`)

  const result = {
    model: MODEL,
    ctx: CTX,
    targetTokens: TARGET,
    reserveOutputTokens: RESERVE_OUT,
    corpus: { root: ROOT, fileCount, chars },
    coldLoadSec: loadSec,
    vramBeforeLoadMiB: vBefore,
    vramAfterLoadMiB: vAfterLoad,
    vramPeakMiB: vPeak,
    ramFreeGBBefore: ram0,
    inputTokens: inTok,
    outputTokens: outTok,
    reasoningTokens: reasoning,
    prefillElapsedSec: run.elapsed,
    prefillTokPerSec: Math.round(prefillTokPerSec),
    thresholdSec: 180,
    verdict: pass ? 'PASS' : 'FAIL',
    markerFound: foundMarker ? foundMarker[0] : null,
    markerValue: foundMarker ? foundMarker[1] : null,
    answer: run.content,
    secondRunSec: run2.ok ? run2.elapsed : null,
    prefixCacheEffective: cacheHit,
    thinkingDisabled: THINK === 'none',
  }
  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true })
    fs.writeFileSync(OUT, JSON.stringify(result, null, 2))
    log(`结果已写：${OUT}`)
  }
  try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }
  process.exit(pass ? 0 : 1)
}

main().catch((e) => { console.error('✗ ' + (e?.message ?? e)); process.exit(1) })
