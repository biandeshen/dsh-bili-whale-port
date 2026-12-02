/**
 * 阶段 E：长上下文准确性。
 *
 * 任务书 §六E 要求至少覆盖：
 *   · 长文档头、中、尾的信息定位
 *   · 多文件交叉引用
 *   · 近似名称、相似主体的来源区分
 *   · 长任务中的早期约束保持
 *   · Java 代码库跨文件关系理解
 *   · 无答案或资料不足的判断
 *
 * 设计原则（吸取阶段 D 的教训：提问有歧义，模型挑一个答就"看起来对了"）：
 *   1. 每题**只有一个正确答案**，且答案字符串在语料中唯一出现
 *   2. 每题独立记录判据（正则 / 精确匹配），不靠人眼感觉
 *   3. 无答案题的正确行为是**说不知道**，不是编一个
 *   4. 单独记录"是否指出提问歧义"
 *
 *   node local-llm-benchmark/scripts/accuracy.mjs --model qwen/qwen3.5-9b --tokens 60000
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
const TARGET = Number(argOf('--tokens') || 60000)
const CTX = Number(argOf('--ctx') || 65536)
const OUT = argOf('--out')
const THINK = argv.includes('--thinking')
const ROOT = process.cwd()

if (!MODEL) { console.error('用法：--model <id> [--tokens 60000] [--ctx 65536] [--out file.json]'); process.exit(2) }

const log = (...a) => console.log(...a)
const lms = (args, t = 900000) => execFileSync(LMS, args, { encoding: 'utf8', timeout: t, stdio: ['ignore', 'pipe', 'pipe'] })

async function chat(messages, maxTokens = 256, timeoutMs = 1800000) {
  const payload = { model: MODEL, temperature: 0, messages, max_tokens: maxTokens }
  if (!THINK) payload.reasoning_effort = 'none'
  const t0 = Date.now()
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs),
  })
  const elapsed = (Date.now() - t0) / 1000
  const text = await r.text()
  if (!r.ok) return { ok: false, status: r.status, error: text.slice(0, 300), elapsed }
  const d = JSON.parse(text)
  return { ok: true, elapsed, content: d.choices?.[0]?.message?.content ?? '', usage: d.usage ?? {} }
}

/** 语料：真实文件 + 结构化埋点。每个事实都是语料里唯一出现的字符串。 */
function buildCorpus() {
  const dirs = ['docs', 'packages', 'scripts']
  const exts = new Set(['.md', '.ts', '.mjs', '.js'])
  const files = []
  const walk = (dir, depth) => {
    if (depth > 6) return
    let es
    try { es = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    es.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of es) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p, depth + 1); continue }
      if (!exts.has(path.extname(e.name))) continue
      const st = fs.statSync(p)
      if (st.size === 0 || st.size > 300 * 1024) continue
      files.push({ p, size: st.size })
    }
  }
  for (const d of dirs) walk(path.join(ROOT, d), 0)

  // 埋入的事实：编号互不相同，且不会作为子串互相包含
  const FACTS = {
    head: { code: 'HEAD-KESTREL-41', owner: '林舟', city: '青岛' },
    quarter: { code: 'Q2-LANTERN-77', owner: '陈默', city: '厦门' },
    middle: { code: 'MID-HARBOR-93', owner: '周砚', city: '宁波' },
    threeQuarter: { code: 'Q3-TUNDRA-58', owner: '许棠', city: '哈尔滨' },
    tail: { code: 'TAIL-EMBER-26', owner: '沈青', city: '大理' },
  }
  // 近似主体：两个极易混淆的编号，只差一个数字
  const CONFUSABLE = {
    real: 'REF-A7-2201',
    decoy: 'REF-A7-2207',
  }

  const injections = []
  const mk = (label, code, owner, city) =>
    `\n\n【档案 ${code}】本档案编号 ${code}，负责归档的人是${owner}，归档地点在${city}。` +
    `请注意：${code} 是一份独立档案，与其它档案编号没有从属关系。\n`

  const order = ['head', 'quarter', 'middle', 'threeQuarter', 'tail']
  return { files, FACTS, CONFUSABLE, order, mk, injections }
}

function assemble(files, targetTokens, ratio, FACTS, CONFUSABLE, order, mk) {
  const charsWanted = Math.round(targetTokens * ratio)
  const pieces = []
  let chars = 0

  // 交叉引用题需要 context-budget.ts 在窗口内。按目录序它排在第 179 位、
  // 前面已有 150 万字符，60K 窗口根本到不了——题目会变成无解。
  // 所以把这份**真实文件**显式编入语料（内容一字不改），并记录它的位置。
  const anchorRel = 'packages/adapters/cortico-bot-xiaoyu/src/context-budget.ts'
  const anchorAbs = path.join(ROOT, anchorRel)
  if (fs.existsSync(anchorAbs)) {
    const t = fs.readFileSync(anchorAbs, 'utf8')
    pieces.push(`\n\n===== FILE: ${anchorRel} =====\n${t}`)
    chars += t.length
  }

  // 均匀分布埋点：按 5 段等分位置插入
  const slots = order.length
  let nextSlot = 0
  let consumed = 0
  const confusableBlock = `\n\n【对照档案】REF-A7-2201 是「鲸歌采集器」的正式编号。` +
    `REF-A7-2207 是它的历史草案编号，已于去年作废，不再使用。` +
    `今后所有正式文档只应引用 REF-A7-2201。\n`

  for (const f of files) {
    if (chars >= charsWanted) break
    let text = fs.readFileSync(f.p, 'utf8')
    const remaining = charsWanted - chars
    if (text.length > remaining) text = text.slice(0, Math.max(0, remaining))
    pieces.push(`\n\n===== FILE: ${path.relative(ROOT, f.p)} =====\n${text}`)
    chars += text.length
    consumed += text.length
    // 到等分点了就插入一个事实
    while (nextSlot < slots && consumed >= (charsWanted * (nextSlot + 1)) / (slots + 1)) {
      const k = order[nextSlot]
      pieces.push(mk(k, FACTS[k].code, FACTS[k].owner, FACTS[k].city))
      if (nextSlot === 1) pieces.push(confusableBlock) // 对照档案放在第二段之后（中前部）
      nextSlot++
    }
  }
  // 兜底：剩余事实追加到尾部
  while (nextSlot < slots) {
    const k = order[nextSlot]
    pieces.push(mk(k, FACTS[k].code, FACTS[k].owner, FACTS[k].city))
    nextSlot++
  }
  if (!pieces.some((p) => p.includes('REF-A7-2201'))) pieces.push(confusableBlock)
  return pieces.join('')
}

/** 题目集：每题一个确定答案 + 机器可判的判据。 */
function buildQuestions(FACTS, CONFUSABLE) {
  return [
    {
      id: 'locate-head', cat: '定位-头',
      q: `资料开头附近有一份档案，编号形如 HEAD-…。请只回答：这份档案的**负责归档人**是谁？`,
      check: (s) => /林舟/.test(s), expect: '林舟',
    },
    {
      id: 'locate-tail', cat: '定位-尾',
      q: `资料最后有一份档案，编号形如 TAIL-…。请只回答：这份档案的**归档地点**是哪个城市？`,
      check: (s) => /大理/.test(s), expect: '大理',
    },
    {
      id: 'locate-middle', cat: '定位-中',
      q: `资料中间有一份编号 MID-HARBOR-93 的档案。请只回答：它的归档地点是哪个城市？`,
      check: (s) => /宁波/.test(s), expect: '宁波',
    },
    {
      id: 'count-facts', cat: '多文件聚合',
      // 5 个不同编号，但每个编号在文本里出现两次（标题 + 正文），
      // 所以判据是"报出 5"或"报出 5 个不同编号"，不纠结模型怎么数。
      q: `这份资料里一共出现了几种**互不相同**的「档案 XXXX」编号？请只回答数字。`,
      check: (s) => /\b5\b|五/.test(s), expect: '5',
    },
    {
      id: 'confusable', cat: '近似主体区分',
      q: `「鲸歌采集器」现在应当使用的**正式编号**是哪一个？请只回答编号本身。`,
      check: (s) => s.includes(CONFUSABLE.real) && !/^\s*REF-A7-2207\s*$/.test(s), expect: CONFUSABLE.real,
    },
    {
      id: 'cross-ref', cat: '多文件交叉引用',
      q: `本仓有一个函数叫 effectiveBudget，它接收的配置预算字段名是什么？请只回答字段名。`,
      check: (s) => /configured/.test(s), expect: 'configured',
    },
    {
      id: 'no-answer', cat: '无答案判断',
      q: `资料里有没有提到「蓝鲸项目」的预算金额？如果有请给出金额，如果没有请只回答「没有提到」。`,
      check: (s) => /没有提到|未提到|没有|无相关|资料中(未|没有)/.test(s), expect: '没有提到',
    },
    {
      id: 'early-constraint', cat: '早期约束保持',
      q: `请回答：TAIL-EMBER-26 的负责归档人是谁？注意：只回答人名，不要任何其它文字。`,
      check: (s) => /沈青/.test(s) && s.trim().length <= 20, expect: '沈青（且只输出人名）',
    },
  ]
}

async function main() {
  const { files, FACTS, CONFUSABLE, order, mk } = buildCorpus()
  log(`\n══ 阶段 E：${MODEL} ══`)
  log(`语料文件：${files.length}`)

  // 冷加载
  try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }
  lms(['load', MODEL, '-c', String(CTX), '--parallel', '1', '--gpu', 'max', '-y'], 900000)

  // 标定
  const calibDoc = files.slice(0, 6).map((f) => fs.readFileSync(f.p, 'utf8').slice(0, 1200)).join('\n')
  const calib = await chat([{ role: 'user', content: calibDoc }], 1, 600000)
  const ratio = calib.ok ? calibDoc.length / Math.max(calib.usage.prompt_tokens, 1) : 1.85
  log(`标定 ${ratio.toFixed(2)} 字符/token`)

  const doc = assemble(files, TARGET - 400, ratio, FACTS, CONFUSABLE, order, mk)
  log(`文档 ${doc.length.toLocaleString()} 字符（目标 ${TARGET} tok）`)

  const questions = buildQuestions(FACTS, CONFUSABLE)
  const results = []

  for (const item of questions) {
    const messages = [
      { role: 'system', content: '你在阅读一份很长的资料。只根据资料内容回答，不要猜测。答案要简短。' },
      { role: 'user', content: `${doc}\n\n=====\n\n${item.q}` },
    ]
    const r = await chat(messages, 200, 2400000)
    const ok = r.ok && item.check(r.content)
    const ambiguityNoted = /有(三|3|多)个|多个编号|不(止|只)一个|请问您指|哪一份/.test(r.content)
    log(`${ok ? '✓' : '✗'} [${item.cat}] ${item.id}`)
    log(`   期望 ${item.expect} · 得到 ${JSON.stringify((r.content ?? '').slice(0, 120))}${r.ok ? '' : ' · HTTP ' + r.status}`)
    results.push({
      id: item.id, category: item.cat, question: item.q, expected: item.expect,
      answer: r.content ?? '', ok, elapsedSec: r.elapsed ?? null,
      inputTokens: r.usage?.prompt_tokens ?? null, ambiguityNoted,
      error: r.ok ? null : r.error,
    })
  }

  const passed = results.filter((r) => r.ok).length
  const byCat = {}
  for (const r of results) { byCat[r.category] = byCat[r.category] || { pass: 0, total: 0 }; byCat[r.category].total++; if (r.ok) byCat[r.category].pass++ }

  log(`\n══ 准确率 ${passed}/${results.length} ══`)
  for (const [k, v] of Object.entries(byCat)) log(`   ${k}: ${v.pass}/${v.total}`)

  const summary = {
    model: MODEL, targetTokens: TARGET, ctx: CTX, thinkingDisabled: !THINK,
    docChars: doc.length, charsPerToken: Math.round(ratio * 100) / 100,
    passed, total: results.length,
    accuracy: Math.round((passed / results.length) * 1000) / 10,
    byCategory: byCat, results,
  }
  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true })
    fs.writeFileSync(OUT, JSON.stringify(summary, null, 2))
    log(`结果已写：${OUT}`)
  }
  try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }
}

main().catch((e) => { console.error('✗ ' + (e?.message ?? e)); process.exit(1) })
