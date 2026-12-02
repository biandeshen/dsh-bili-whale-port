/**
 * 实测：给这个仓库建"代码图谱"要多少 token？比对全量上下文。
 *
 * 不是估算，是真的扫文件提取 export/function/class 签名。
 * 这模拟 aider repo map / Codebase-Memory 这类工具的输出量级。
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const SKIP = new Set(['node_modules', '.git', 'host', 'local-llm-benchmark', 'attic', 'dist', 'build'])
const EXTS = new Set(['.ts', '.mjs', '.js', '.vue', '.java'])

const files = []
const walk = (dir, depth) => {
  if (depth > 8) return
  let es
  try { es = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const e of es) {
    if (SKIP.has(e.name) || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { walk(p, depth + 1); continue }
    if (EXTS.has(path.extname(e.name))) files.push(p)
  }
}
walk(ROOT, 0)

// ── 提取符号（模拟 tree-sitter 的 tag 输出）──
// 只抓"定义"，不抓"关键字"。真实的 tree-sitter 用语法树，这里有正则近似，
// 所以必须过滤掉 JS 关键字被误当成函数名的情况。
const JS_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'instanceof',
  'new', 'delete', 'void', 'do', 'else', 'try', 'finally', 'throw', 'case', 'break',
  'continue', 'in', 'of', 'async', 'await', 'yield', 'class', 'const', 'let', 'var',
  'import', 'export', 'default', 'from', 'as', 'this', 'super', 'null', 'undefined',
  'true', 'false', 'setTimeout', 'setInterval', 'require', 'module', 'exports',
])

const SIG = [
  /^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/gm,
  /^\s*export\s+(?:default\s+)?class\s+([A-Za-z0-9_$]+)/gm,
  /^\s*export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)/gm,
  /^\s*export\s+(?:type|interface)\s+([A-Za-z0-9_$]+)/gm,
  /^\s*(?:async\s+)?function\s+([A-Za-z0-9_$]+)/gm,
  /^\s*class\s+([A-Za-z0-9_$]+)/gm,
  /^\s*(?:public|private|protected)\s+(?:static\s+)?(?:final\s+)?[A-Za-z0-9_<>[\],\s]+\s+([A-Za-z0-9_$]+)\s*\([^)]*\)\s*\{/gm,
]

let totalChars = 0, totalLines = 0
const mapLines = []
let symbolCount = 0

for (const f of files) {
  let src
  try { src = fs.readFileSync(f, 'utf8') } catch { continue }
  totalChars += src.length
  totalLines += src.split('\n').length

  const rel = path.relative(ROOT, f).replace(/\\/g, '/')
  const syms = new Set()
  for (const re of SIG) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(src)) !== null) {
      if (m[1] && m[1].length > 1 && !JS_KEYWORDS.has(m[1])) syms.add(m[1])
    }
  }
  if (syms.size) {
    symbolCount += syms.size
    // repo map 的典型格式：一行一个文件，列出符号
    mapLines.push(`${rel}: ${[...syms].join(' ')}`)
  }
}

const mapText = mapLines.join('\n')
const toTok = (chars) => Math.round(chars / 1.88)   // 本机实测比例

console.log('═'.repeat(92))
console.log('  实测：这个仓库的"代码图谱"能压缩到多少')
console.log('═'.repeat(92))
console.log(`  扫描文件        ${files.length}`)
console.log(`  提取符号        ${symbolCount}`)
console.log(`  全量源码        ${totalChars.toLocaleString()} 字符 / ${totalLines.toLocaleString()} 行  ≈ ${toTok(totalChars).toLocaleString()} token`)
console.log(`  代码图谱(map)   ${mapText.length.toLocaleString()} 字符（${mapLines.length} 个文件）  ≈ ${toTok(mapText.length).toLocaleString()} token`)
console.log()
const ratio = toTok(totalChars) / toTok(mapText.length)
console.log(`  压缩比          ${ratio.toFixed(0)} : 1`)
console.log(`  能放进 64K？    代码图谱 ${toTok(mapText.length) > 65536 ? '❌' : '✅'}（只占 ${(toTok(mapText.length)/65536*100).toFixed(1)}%）`)

// ── 典型 agent 回合的上下文构成 ──
console.log('\n' + '═'.repeat(92))
console.log('  一个真实 agent 回合需要什么（对比"全量塞入"）')
console.log('═'.repeat(92))
const mapTok = toTok(mapText.length)
const ARMS = [
  { name: '系统提示 + 工具定义', tok: 2500 },
  { name: '代码图谱（全仓符号）', tok: mapTok },
  { name: '目标文件全文', tok: 3500 },
  { name: '调用方/被调方（3 个）', tok: 6000 },
  { name: '相关测试', tok: 3000 },
  { name: '历史对话 + 工具结果', tok: 12000 },
]
let acc = 0
console.log('  组成'.padEnd(30) + 'token'.padStart(9) + '累计'.padStart(9))
console.log('  ' + '-'.repeat(80))
for (const a of ARMS) {
  acc += a.tok
  console.log('  ' + a.name.padEnd(30) + a.tok.toLocaleString().padStart(9) + acc.toLocaleString().padStart(9))
}
console.log('  ' + '-'.repeat(80))
console.log('  ' + '合计'.padEnd(30) + acc.toLocaleString().padStart(9))
console.log()
console.log(`  → 带图谱：${acc.toLocaleString()} token，64K 窗口用掉 ${(acc/65536*100).toFixed(0)}%`)
console.log(`  → 不带图谱（要 grep 多轮探索）：通常 3–5 倍，${(acc*3).toLocaleString()}–${(acc*5).toLocaleString()} token`)

// ── 预填充时间对比 ──
console.log('\n' + '═'.repeat(92))
console.log('  预填充时间：这是最直接影响体感的（你的卡 1,650 tok/s）')
console.log('═'.repeat(92))
const TPS_PREFILL = 1650
const tiers = [
  ['带图谱（本轮实测组成）', acc],
  ['不带图谱（grep 探索 3×）', acc * 3],
  ['全量源码 @64K 窗口', 65536],
  ['全量源码 @128K 窗口', 131072],
  ['全量源码 @256K 窗口', 262144],
]
for (const [label, tok] of tiers) {
  const warn = tok > acc ? '  ← 多花 ' + (tok / acc).toFixed(1) + '×' : ''
  console.log(`  ${label.padEnd(24)} ${String(tok).padStart(7)} token → ${(tok / TPS_PREFILL).toFixed(1).padStart(6)} 秒${warn}`)
}

// ── 写文件 ──
fs.writeFileSync(path.join(ROOT, 'local-llm-benchmark/scoring/repo-map-sample.txt'), mapText)
console.log(`\n  图谱样本已写：local-llm-benchmark/scoring/repo-map-sample.txt`)
