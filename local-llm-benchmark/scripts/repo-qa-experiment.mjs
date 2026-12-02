/**
 * 只读对照实验：塞文件 vs 工具检索，在同一 9B / 64K 预算下回答真实大仓的全局问题。
 *
 * 协议见 results/repo-qa-experiment.json 的 protocol 字段（执行前冻结）。
 * 安全：**严格只读**。工具只有 grep / read_file / finish，全部限制在仓库根内，
 *      不写任何文件、不建索引、不改仓库。
 *
 *   node local-llm-benchmark/scripts/repo-qa-experiment.mjs --model qwen/qwen3.5-9b
 *
 * 三臂：
 *   A dump      按路径序塞入仓库前 ~60K token，问 3 题
 *   B retrieval 给仓库图谱 + grep/read_file，让模型自己找，问 3 题
 *   C oracle    只给含答案的单个文件（理解力上界），问 3 题
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const argv = process.argv.slice(2)
const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
const BASE = process.env.LMS_BASE || 'http://127.0.0.1:1234'
const MODEL = argOf('--model')
const OUT = argOf('--out')
const DUMP_BUDGET_TOK = Number(argOf('--dump-tokens') || 60000)
const MAX_TURNS = Number(argOf('--max-turns') || 8)
const ROOT = process.cwd()
const CHARS_PER_TOK = 1.88

if (!MODEL) { console.error('用法：--model <id> [--out file.json]'); process.exit(2) }

const log = (...a) => console.log(...a)
const toTok = (chars) => Math.round(chars / CHARS_PER_TOK)

const SKIP = new Set(['node_modules', '.git', 'host', 'local-llm-benchmark', 'attic', 'dist', 'build', '.qoder'])
const EXTS = new Set(['.ts', '.mjs', '.js', '.vue'])

function walkFiles() {
  const out = []
  const walk = (d, depth) => {
    if (depth > 8) return
    let es
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (SKIP.has(e.name) || e.name.startsWith('.')) continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) { walk(p, depth + 1); continue }
      if (EXTS.has(path.extname(e.name))) out.push(p)
    }
  }
  walk(ROOT, 0)
  return out.sort((a, b) => a.localeCompare(b))
}

const FILES = walkFiles()

// ── 仓库图谱（复用 repo-map-measure 的正则近似）──
const JS_KEYWORDS = new Set(['if','for','while','switch','catch','function','return','typeof','instanceof','new','delete','void','do','else','try','finally','throw','case','break','continue','in','of','async','await','yield','class','const','let','var','import','export','default','from','as','this','super','null','undefined','true','false','setTimeout','setInterval','require','module','exports'])
const SIG = [
  /^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/gm,
  /^\s*export\s+(?:default\s+)?class\s+([A-Za-z0-9_$]+)/gm,
  /^\s*export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)/gm,
  /^\s*export\s+(?:type|interface)\s+([A-Za-z0-9_$]+)/gm,
  /^\s*(?:async\s+)?function\s+([A-Za-z0-9_$]+)/gm,
  /^\s*class\s+([A-Za-z0-9_$]+)/gm,
]
function buildRepoMap() {
  const lines = []
  for (const f of FILES) {
    let src
    try { src = fs.readFileSync(f, 'utf8') } catch { continue }
    const syms = new Set()
    for (const re of SIG) {
      re.lastIndex = 0
      let m
      while ((m = re.exec(src)) !== null) if (m[1] && m[1].length > 1 && !JS_KEYWORDS.has(m[1])) syms.add(m[1])
    }
    if (syms.size) lines.push(`${path.relative(ROOT, f).replace(/\\/g, '/')}: ${[...syms].join(' ')}`)
  }
  return lines.join('\n')
}

// ── 只读工具实现（严格限制在仓库根内）──
function safeJoin(rel) {
  const p = path.resolve(ROOT, rel)
  if (!p.startsWith(path.resolve(ROOT))) throw new Error(`路径越界：${rel}`)
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error(`不是文件：${rel}`)
  return p
}
function toolGrep(pattern) {
  let re
  try { re = new RegExp(pattern, 'g') } catch { return `无效正则：${pattern}` }
  const hits = []
  for (const f of FILES) {
    if (hits.length >= 40) break
    let src
    try { src = fs.readFileSync(f, 'utf8') } catch { continue }
    const lines = src.split('\n')
    for (let i = 0; i < lines.length && hits.length < 40; i++) {
      re.lastIndex = 0
      if (re.test(lines[i])) hits.push(`${path.relative(ROOT, f).replace(/\\/g, '/')}:${i + 1}: ${lines[i].trim().slice(0, 160)}`)
    }
  }
  return hits.length ? hits.join('\n') : '无匹配'
}
function toolRead(rel) {
  const p = safeJoin(rel)
  const s = fs.readFileSync(p, 'utf8')
  return s.slice(0, 24000) + (s.length > 24000 ? '\n…（截断）' : '')
}

async function chat(messages, tools, maxTokens = 1024) {
  const payload = { model: MODEL, temperature: 0, messages, max_tokens: maxTokens, reasoning_effort: 'none' }
  if (tools) { payload.tools = tools; payload.tool_choice = 'auto' }
  let lastErr
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(`${BASE}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(600000) })
      const t = await r.text()
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${t.slice(0, 200)}`)
      const d = JSON.parse(t)
      return { message: d.choices?.[0]?.message ?? {}, usage: d.usage ?? {} }
    } catch (e) {
      lastErr = e
      if (attempt === 0 && /ECONNRESET|ECONNREFUSED|EPIPE|fetch failed/i.test(String(e?.message) + String(e?.cause?.code))) { await new Promise((r) => setTimeout(r, 2000)); continue }
      throw e
    }
  }
  throw lastErr
}

// ── 题目（ground truth 已单独核实；q1 在 60K 窗口内，q2/q3 在窗口外）──
// 注意：q1 答案在 60K 内（对照）；q2/q3 在窗口外（真正的检索测试）。
const QUESTIONS = [
  { id: 'q1', q: '仓库里有一个常量叫 FALLBACK_MAX_TOKENS，它的值是多少？只回答数字，不要解释。', match: (s) => /64[_,]?000/.test(s), truth: '64000（源码写 64_000）', inWindow: true },
  { id: 'q2', q: '仓库里有一个常量叫 STALL_STEP_MAX，它的值是多少？只回答数字。', match: (s) => /(^|\D)6(\D|$)/.test(s.trim()), truth: '6（stall-backoff.ts）', inWindow: false },
  { id: 'q3', q: '仓库里有一个常量叫 STALL_MAX_MINUTES，它的值是多少？只回答数字。', match: (s) => /(^|\D)60(\D|$)/.test(s.trim()), truth: '60（stall-backoff.ts）', inWindow: false },
]

const TOOLS = [
  { type: 'function', function: { name: 'grep', description: '在仓库中按正则搜索，返回 file:line: 片段（最多 40 条）', parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] } } },
  { type: 'function', function: { name: 'read_file', description: '读取仓库内一个文件（相对仓库根的路径）', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'finish', description: '提交最终答案', parameters: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] } } },
]

// ── 臂 A：塞文件 ──
function buildDump() {
  const budget = DUMP_BUDGET_TOK * CHARS_PER_TOK
  const parts = []
  let chars = 0
  let covered = 0
  for (const f of FILES) {
    if (chars >= budget) break
    let src
    try { src = fs.readFileSync(f, 'utf8') } catch { continue }
    const remain = budget - chars
    const take = src.length > remain ? src.slice(0, remain) : src
    parts.push(`\n===== FILE: ${path.relative(ROOT, f).replace(/\\/g, '/')} =====\n${take}`)
    chars += take.length
    covered++
  }
  return { text: parts.join(''), chars, covered, tokens: toTok(chars) }
}

async function armDump() {
  const dump = buildDump()
  log(`  [A] 塞入 ${dump.covered}/${FILES.length} 文件 · ${dump.chars.toLocaleString()} 字符 ≈ ${dump.tokens.toLocaleString()} token`)
  const results = []
  for (const Q of QUESTIONS) {
    const { message, usage } = await chat([
      { role: 'system', content: '下面是仓库的一部分源码。只根据这些内容回答问题；如果内容里没有答案，回答「未包含」。' },
      { role: 'user', content: `${dump.text}\n\n=====\n问题：${Q.q}` },
    ], undefined, 128)
    const ans = (message.content ?? '').trim()
    results.push({ id: Q.id, ok: Q.match(ans), answer: ans.slice(0, 120), promptTokens: usage.prompt_tokens ?? null })
    log(`    ${Q.id} ${Q.match(ans) ? '✓' : '✗'}  "${ans.slice(0, 60)}"`)
  }
  return { coveredFiles: dump.covered, totalFiles: FILES.length, dumpTokens: dump.tokens, results }
}

// ── 臂 B：工具检索 ──
async function armRetrieval(repoMap) {
  log(`  [B] 图谱 ${toTok(repoMap.length).toLocaleString()} token + grep/read_file，每题 ≤${MAX_TURNS} 轮`)
  const results = []
  for (const Q of QUESTIONS) {
    const messages = [
      { role: 'system', content: `你是代码检索助手。仓库很大（${FILES.length} 个文件），你只能看到下面的代码图谱。\n允许的工具：grep（正则搜索）、read_file（读文件）、finish（提交答案）。\n请用 grep 定位、read_file 确认，找到答案后调用 finish。\n\n===== 仓库图谱 =====\n${repoMap}` },
      { role: 'user', content: Q.q },
    ]
    let calls = 0, promptTokens = 0, answer = '', ok = false, finished = false
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const { message, usage } = await chat(messages, TOOLS, 1024)
      promptTokens += usage.prompt_tokens ?? 0
      messages.push({ role: 'assistant', content: message.content ?? '', tool_calls: message.tool_calls })
      const tcs = message.tool_calls ?? []
      if (!tcs.length) { answer = (message.content ?? '').trim(); break }
      for (const c of tcs) {
        calls++
        let args = {}
        try { args = JSON.parse(c.function?.arguments ?? '{}') } catch { args = {} }
        const name = c.function?.name
        let out = ''
        try {
          if (name === 'grep') out = toolGrep(args.pattern)
          else if (name === 'read_file') out = toolRead(args.path)
          else if (name === 'finish') { answer = String(args.answer ?? ''); finished = true; out = '已提交' }
          else out = `未知工具：${name}`
        } catch (e) { out = `工具失败：${String(e?.message ?? e)}` }
        messages.push({ role: 'tool', tool_call_id: c.id, content: out })
        if (finished) break
      }
      if (finished) break
    }
    ok = Q.match(answer)
    results.push({ id: Q.id, ok, answer: answer.slice(0, 120), calls, promptTokens, finished })
    log(`    ${Q.id} ${ok ? '✓' : '✗'}  "${answer.slice(0, 60)}"  (${calls} 调, ${promptTokens} prompt tok)`)
  }
  return { results }
}

// ── 臂 C：神谕（只给含答案的文件）──
async function armOracle() {
  const oracleFiles = {
    q1: 'packages/adapters/cortico-bot-xiaoyu/src/context-budget.ts',
    q2: 'packages/adapters/cortico-bot-xiaoyu/src/stall-backoff.ts',
    q3: 'packages/adapters/cortico-bot-xiaoyu/src/stall-backoff.ts',
  }
  log('  [C] 神谕：每题只给含答案的单个文件（理解力上界）')
  const results = []
  for (const Q of QUESTIONS) {
    const rel = oracleFiles[Q.id]
    let src = ''
    try { src = fs.readFileSync(path.join(ROOT, rel), 'utf8') } catch { src = '(读不到)' }
    const { message, usage } = await chat([
      { role: 'system', content: '下面是一个源码文件。只根据它回答问题。' },
      { role: 'user', content: `${src.slice(0, 30000)}\n\n=====\n问题：${Q.q}` },
    ], undefined, 128)
    const ans = (message.content ?? '').trim()
    results.push({ id: Q.id, file: rel, ok: Q.match(ans), answer: ans.slice(0, 120), promptTokens: usage.prompt_tokens ?? null })
    log(`    ${Q.id} ${Q.match(ans) ? '✓' : '✗'}  "${ans.slice(0, 60)}"`)
  }
  return { results }
}

async function main() {
  log(`\n══ 只读对照实验：${MODEL} ══`)
  log(`仓库：${ROOT}`)
  log(`可搜文件：${FILES.length}`)
  const repoMap = buildRepoMap()
  log(`图谱：${toTok(repoMap.length).toLocaleString()} token（覆盖 ${repoMap.split('\n').length} 文件）`)

  const protocol = {
    version: 1,
    decision: '9B/64K 能否靠工具检索回答大仓全局问题，代价多少 token',
    arms: { A: 'dump(60K前缀)', B: 'retrieval(map+grep+read)', C: 'oracle(单文件=理解上界)' },
    model: MODEL, temperature: 0, reasoningEffort: 'none',
    repoFiles: FILES.length, repoMapTokens: toTok(repoMap.length),
    questions: QUESTIONS.map((q) => ({ id: q.id, q: q.q, truth: q.truth })),
    frozenAt: new Date().toISOString(),
  }

  log('\n── 臂 A：塞文件 ──')
  const A = await armDump()
  log('\n── 臂 B：工具检索 ──')
  const B = await armRetrieval(repoMap)
  log('\n── 臂 C：神谕上界 ──')
  const C = await armOracle()

  // ── 汇总 ──
  const sum = (arr) => arr.filter((r) => r.ok).length
  const tokOf = (arr) => arr.reduce((a, r) => a + (r.promptTokens ?? 0), 0)
  log('\n' + '═'.repeat(70))
  log('  结果（正确/总数 · 总 prompt token）')
  log('═'.repeat(70))
  log(`  A 塞文件    ${sum(A.results)}/3 · ${tokOf(A.results).toLocaleString()} tok · 覆盖 ${A.coveredFiles}/${A.totalFiles} 文件`)
  log(`  B 工具检索  ${sum(B.results)}/3 · ${tokOf(B.results).toLocaleString()} tok · 调用 ${B.results.reduce((a, r) => a + r.calls, 0)} 次`)
  log(`  C 神谕上界  ${sum(C.results)}/3 · ${tokOf(C.results).toLocaleString()} tok`)

  const out = { protocol, repoMapTokens: toTok(repoMap.length), armA: A, armB: B, armC: C, summary: { A: sum(A.results), B: sum(B.results), C: sum(C.results) } }
  if (OUT) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(out, null, 2)); log(`\n结果已写：${OUT}`) }
}

main().catch((e) => { console.error('✗ ' + (e?.message ?? e)); process.exit(1) })
