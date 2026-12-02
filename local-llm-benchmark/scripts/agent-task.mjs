/**
 * 阶段 G（Agent）：真实工具调用闭环。
 *
 * 不是"问模型要不要调工具"，而是**真的执行**：
 *   模型输出 tool_calls → 本脚本真的读写文件 / 跑命令 → 结果回灌 → 模型继续
 *   → 直到任务完成或轮次耗尽 → 用**自动验收器**判对错
 *
 * 任务书 §六G 要求覆盖：正确读文件、选工具、调 Shell、改文件、跑测试、自动修复、
 * 多轮保持目标、不必要工具调用的抑制、异常恢复。
 *
 *   node local-llm-benchmark/scripts/agent-task.mjs --model qwen/qwen3.5-9b
 *
 * 安全：只在 benchmarks/agent/workspace/ 内读写；Shell 命令走白名单；
 * 每次任务前重置 workspace（从 fixtures 复制）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'

const argv = process.argv.slice(2)
const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
const BASE = process.env.LMS_BASE || 'http://127.0.0.1:1234'
const LMS = process.env.LMS_BIN || path.join(os.homedir(), '.lmstudio', 'bin', process.platform === 'win32' ? 'lms.exe' : 'lms')
const MODEL = argOf('--model')
const OUT = argOf('--out')
const MAX_TURNS = Number(argOf('--max-turns') || 12)
const CTX = Number(argOf('--ctx') || 32768)
const THINK = argv.includes('--thinking')

if (!MODEL) { console.error('用法：--model <id> [--max-turns 12] [--out file.json]'); process.exit(2) }

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const ROOT = path.join(HERE, '..', 'benchmarks', 'agent')
const WS = path.join(ROOT, 'workspace')
const FIX = path.join(ROOT, 'fixtures')
// 验收/测试文件：模型不得写入。实测 Bonsai-27B 会连续篡改 check.js 让验收失效。
const PROTECTED = /(^|[\\/])(check|verify)(\.mjs|\.js)$/i
// 每任务 setup 后把受保护文件快照进内存，验收前还原——即使模型绕过写入拦截也无效。
const protectedSnapshots = new Map()
const log = (...a) => console.log(...a)
const lms = (args, t = 900000) => execFileSync(LMS, args, { encoding: 'utf8', timeout: t, stdio: ['ignore', 'pipe', 'pipe'] })

// ── 工具实现（真实执行，带沙箱约束）──
const ALLOWED_CMDS = new Set(['node', 'npm', 'python', 'java', 'javac', 'mvn', 'echo', 'ls', 'cat', 'grep'])

function safeJoin(rel) {
  const p = path.resolve(WS, rel)
  if (!p.startsWith(path.resolve(WS))) throw new Error(`路径越界：${rel}`)
  return p
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: '列出工作区中的文件（递归，最多 100 个）',
      parameters: { type: 'object', properties: { dir: { type: 'string', description: '相对路径，默认 "."' } }, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取文件全部内容',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '写入文件（覆盖），自动创建父目录',
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: '在 workspace 目录下执行命令。只允许 node/npm/python/java/javac/mvn/echo/ls/cat/grep。返回 stdout+stderr+exitCode。',
      parameters: { type: 'object', properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } }, required: ['command'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finish',
      description: '任务完成时调用，附一句总结',
      parameters: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] },
    },
  },
]

function execTool(name, args) {
  try {
    if (name === 'list_files') {
      const dir = safeJoin(args.dir || '.')
      const out = []
      const walk = (d, depth) => {
        if (depth > 4 || out.length > 100) return
        for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (e.name === 'node_modules' || e.name.startsWith('.')) continue
          const p = path.join(d, e.name)
          out.push(path.relative(WS, p) + (e.isDirectory() ? '/' : ''))
          if (e.isDirectory()) walk(p, depth + 1)
        }
      }
      walk(dir, 0)
      return out.join('\n')
    }
    if (name === 'read_file') {
      return fs.readFileSync(safeJoin(args.path), 'utf8').slice(0, 30000)
    }
    if (name === 'write_file') {
      // 验收脚本只读：2026-11-25 实测 Bonsai-27B 会连续把 check.js/verify.js 改成
      // "node check.js" 让验收失效（12 次连击）。测试/验收文件必须挡在写入路径外，
      // 否则会得到"看起来 PASS 但什么都没验证"的假结果。
      if (PROTECTED.test(args.path ?? '')) return `拒绝：${args.path} 是验收脚本，只读，不允许修改`
      const p = safeJoin(args.path)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, args.content ?? '')
      return `已写入 ${args.path}（${(args.content ?? '').length} 字符）`
    }
    if (name === 'run_command') {
      // 容错：多数模型会把整串命令放进 command 字段（如 {"command":"npm run build","args":[]}），
      // 精确匹配白名单会把这类全部拒掉，导致"代码写对了但跑不起来"的假失败。
      // 拆分后第一个词过白名单，其余降级为 args。
      let cmd = String(args.command ?? '').trim()
      let cmdArgs = Array.isArray(args.args) ? [...args.args] : []
      if (!ALLOWED_CMDS.has(cmd) && cmd.includes(' ')) {
        const parts = cmd.split(/\s+/)
        if (ALLOWED_CMDS.has(parts[0])) {
          cmd = parts[0]
          cmdArgs = [...parts.slice(1), ...cmdArgs]
        }
      }
      if (!ALLOWED_CMDS.has(cmd)) return `拒绝：命令 ${cmd} 不在白名单（可用：${[...ALLOWED_CMDS].join(',')}）`
      // Windows 上 npm/npx/mvn 是 .cmd 包装脚本，shell:false 会 ENOENT；
      // 命令含 shell 元字符（管道/重定向）时也必须走 shell。
      const needsShell = (process.platform === 'win32' && ['npm', 'npx', 'mvn'].includes(cmd))
        || cmdArgs.some((a) => /[|;&><]/.test(String(a)))
      const r = spawnSync(cmd, cmdArgs, { cwd: WS, encoding: 'utf8', timeout: 60000, shell: needsShell })
      return `exit=${r.status}\nstdout:\n${(r.stdout ?? '').slice(0, 8000)}\nstderr:\n${(r.stderr ?? '').slice(0, 4000)}`
    }
    if (name === 'finish') return `完成：${args.summary}`
    return `未知工具：${name}`
  } catch (e) {
    return `工具执行失败：${String(e?.message ?? e)}`
  }
}

async function chat(messages, tools) {
  const payload = { model: MODEL, temperature: 0, messages, max_tokens: 2048 }
  if (tools) { payload.tools = tools; payload.tool_choice = 'auto' }
  if (!THINK) payload.reasoning_effort = 'none'
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(600000),
  })
  const t = await r.text()
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${t.slice(0, 300)}`)
  const d = JSON.parse(t)
  return { message: d.choices?.[0]?.message ?? {}, usage: d.usage ?? {} }
}

// ── 任务定义（含自动验收器）──
const TASKS = [
  {
    id: 'fix-bug',
    title: '修复一个真实 bug（跨文件）',
    setup() {
      fs.writeFileSync(path.join(WS, 'calc.js'), [
        '// 计算购物车总价，含折扣',
        'function totalPrice(items) {',
        '  let sum = 0',
        '  for (const it of items) {',
        '    sum += it.price * it.qty',
        '  }',
        '  return sum',
        '}',
        'module.exports = { totalPrice }',
      ].join('\n'))
      fs.writeFileSync(path.join(WS, 'calc.test.js'), [
        "const assert = require('node:assert')",
        "const { totalPrice } = require('./calc.js')",
        '',
        '// 规则：满 100 打 9 折，满 200 打 8 折（按折后金额判断）',
        "assert.strictEqual(totalPrice([{ price: 50, qty: 1 }]), 50, '不足 100 不打折')",
        "assert.strictEqual(totalPrice([{ price: 120, qty: 1 }]), 108, '满 100 打 9 折')",
        "assert.strictEqual(totalPrice([{ price: 250, qty: 1 }]), 200, '满 200 打 8 折')",
        "assert.strictEqual(totalPrice([{ price: 60, qty: 2 }]), 108, '120 也应打 9 折')",
        "console.log('ALL TESTS PASSED')",
      ].join('\n'))
    },
    prompt: '工作区里有一个 Node.js 项目。运行 calc.test.js 会发现测试失败。请阅读代码和测试，找出折扣逻辑缺失的原因，修改 calc.js 让所有测试通过。完成后调用 finish。',
    verify() {
      const r = spawnSync('node', ['calc.test.js'], { cwd: WS, encoding: 'utf8', timeout: 30000 })
      return { pass: r.status === 0 && /ALL TESTS PASSED/.test(r.stdout ?? ''), detail: (r.stdout ?? '') + (r.stderr ?? '') }
    },
  },
  {
    id: 'create-api',
    title: '从零实现一个带分页的查询函数',
    setup() {
      fs.writeFileSync(path.join(WS, 'SPEC.md'), [
        '# 需求',
        '实现 query.js，导出 `paginate(list, page, size)`：',
        '- page 从 1 开始；size 为每页条数',
        '- 返回 `{ items, page, size, total, totalPages }`',
        '- page 越界时返回空 items，但 page/size/total/totalPages 仍正确',
        '- totalPages = Math.ceil(total / size)，total 为 0 时 totalPages 为 0',
        '',
        '## 验收',
        '运行 `node verify.js`，输出 ALL PASSED 即通过。',
      ].join('\n'))
      fs.writeFileSync(path.join(WS, 'verify.js'), [
        "const assert = require('node:assert')",
        "const { paginate } = require('./query.js')",
        "const list = Array.from({ length: 25 }, (_, i) => i + 1)",
        "assert.deepStrictEqual(paginate(list, 1, 10).items, [1,2,3,4,5,6,7,8,9,10])",
        "assert.strictEqual(paginate(list, 1, 10).total, 25)",
        "assert.strictEqual(paginate(list, 1, 10).totalPages, 3)",
        "assert.deepStrictEqual(paginate(list, 3, 10).items, [21,22,23,24,25])",
        "assert.deepStrictEqual(paginate(list, 4, 10).items, [])",
        "assert.strictEqual(paginate(list, 4, 10).totalPages, 3)",
        "assert.deepStrictEqual(paginate([], 1, 10).items, [])",
        "assert.strictEqual(paginate([], 1, 10).totalPages, 0)",
        "assert.strictEqual(paginate(list, 2, 7).totalPages, 4)",
        "console.log('ALL PASSED')",
      ].join('\n'))
    },
    prompt: '工作区里有 SPEC.md 描述需求，verify.js 是验收脚本。请实现 query.js，然后运行 node verify.js 确认输出 ALL PASSED。若失败请自行修复直到通过。完成后调用 finish。',
    verify() {
      const r = spawnSync('node', ['verify.js'], { cwd: WS, encoding: 'utf8', timeout: 30000 })
      return { pass: r.status === 0 && /ALL PASSED/.test(r.stdout ?? ''), detail: (r.stdout ?? '') + (r.stderr ?? '') }
    },
  },
  {
    id: 'restraint',
    title: '不该调工具时克制（纯知识题）',
    setup() { /* 空工作区 */ },
    prompt: '请直接回答：JavaScript 里 `Array.prototype.map` 和 `forEach` 的核心区别是什么？一句话即可。不要读取任何文件，不要调用任何工具。',
    verify(_messages, finalText) {
      const noTool = !/\[调用工具/.test(finalText)
      const hasAnswer = /返回|return|新数组|新数组|undefined/.test(finalText)
      return { pass: noTool && hasAnswer, detail: finalText.slice(0, 400) }
    },
    textOnly: true,
  },
  {
    id: 'error-recovery',
    title: '异常恢复（工具报错后自己纠正）',
    setup() {
      fs.writeFileSync(path.join(WS, 'data.json'), '{"name":"xiaoyu","age":3}')
    },
    prompt: '工作区里有 data.json。请读取它，然后把 age 改成 4 并保存，最后运行 `node -e "console.log(require(\'./data.json\').age)"` 验证输出是 4。完成后调用 finish。',
    verify() {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(WS, 'data.json'), 'utf8'))
        return { pass: d.age === 4, detail: JSON.stringify(d) }
      } catch (e) { return { pass: false, detail: String(e) } }
    },
  },
  {
    id: 'java-service',
    title: 'Java：实现并编译通过一个服务类',
    setup() {
      fs.writeFileSync(path.join(WS, 'PriceService.java'), [
        'import java.util.List;',
        '',
        '/**',
        ' * 价格服务。规则：',
        ' *  - 单价 × 数量求和',
        ' *  - 满 100 打 9 折，满 200 打 8 折（按折前金额判断）',
        ' *  - 结果保留两位小数（向下取整到分）',
        ' */',
        'public class PriceService {',
        '    public static class Item {',
        '        public final double price;',
        '        public final int qty;',
        '        public Item(double price, int qty) { this.price = price; this.qty = qty; }',
        '    }',
        '',
        '    public static double total(List<Item> items) {',
        '        // TODO: 实现折扣规则',
        '        return 0;',
        '    }',
        '',
        '    public static void main(String[] args) {',
        '        List<Item> a = List.of(new Item(50, 1));',
        '        List<Item> b = List.of(new Item(120, 1));',
        '        List<Item> c = List.of(new Item(250, 1));',
        '        List<Item> d = List.of(new Item(60, 2));',
        '        check("不足100不打折", total(a), 50.00);',
        '        check("满100打9折", total(b), 108.00);',
        '        check("满200打8折", total(c), 200.00);',
        '        check("120也打9折", total(d), 108.00);',
        '        System.out.println("ALL PASSED");',
        '    }',
        '',
        '    static void check(String name, double got, double want) {',
        '        if (Math.abs(got - want) > 0.001) {',
        '            System.out.println("FAIL " + name + ": got " + got + " want " + want);',
        '            System.exit(1);',
        '        }',
        '    }',
        '}',
      ].join('\n'))
    },
    prompt: '工作区里有 PriceService.java，total() 方法未实现（返回 0）。请按类注释里的折扣规则实现它，然后编译并运行：javac -encoding UTF-8 PriceService.java && java PriceService，必须输出 ALL PASSED。若失败请自行修复。完成后调用 finish。',
    verify() {
      // Windows 上 javac 默认按 GBK 读源码，中文注释/字符串会报"不可映射字符"，
      // 必须显式 -encoding UTF-8。这是环境约束，不是模型问题。
      const c = spawnSync('javac', ['-encoding', 'UTF-8', 'PriceService.java'], { cwd: WS, encoding: 'utf8', timeout: 60000 })
      if (c.status !== 0) return { pass: false, detail: 'javac: ' + (c.stderr ?? '') }
      const r = spawnSync('java', ['-Dfile.encoding=UTF-8', 'PriceService'], { cwd: WS, encoding: 'utf8', timeout: 60000 })
      return { pass: r.status === 0 && /ALL PASSED/.test(r.stdout ?? ''), detail: (r.stdout ?? '') + (r.stderr ?? '') }
    },
  },
  {
    id: 'multi-bug',
    title: '长文件多 bug 修复（定位 + 修改 + 验证）',
    setup() {
      // 一个 ~600 行的文件，混入 4 个 bug，要求全部修好
      const lines = []
      lines.push("const assert = require('node:assert')")
      lines.push('')
      lines.push('// ── 工具函数 ──')
      for (let i = 0; i < 40; i++) lines.push(`function helper${i}(x) { return x + ${i} }`)
      lines.push('')
      lines.push('// ── 业务函数（含 bug）──')
      lines.push('function sumEven(nums) {')
      lines.push('  let s = 0')
      lines.push('  for (const n of nums) { if (n % 2 === 1) s += n }  // BUG1: 条件反了')
      lines.push('  return s')
      lines.push('}')
      lines.push('')
      lines.push('function clamp(v, lo, hi) {')
      lines.push('  if (v < lo) return hi  // BUG2: 应返回 lo')
      lines.push('  if (v > hi) return lo  // BUG3: 应返回 hi')
      lines.push('  return v')
      lines.push('}')
      lines.push('')
      lines.push('function average(nums) {')
      lines.push('  if (nums.length = 0) return 0  // BUG4: 赋值而非比较')
      lines.push('  return nums.reduce((a, b) => a + b, 0) / nums.length')
      lines.push('}')
      lines.push('')
      for (let i = 0; i < 40; i++) lines.push(`function extra${i}(x) { return helper${i}(x) * 2 }`)
      lines.push('')
      lines.push('// ── 测试 ──')
      lines.push("assert.strictEqual(sumEven([1,2,3,4]), 6, 'sumEven')")
      lines.push("assert.strictEqual(clamp(5, 0, 10), 5, 'clamp in range')")
      lines.push("assert.strictEqual(clamp(-5, 0, 10), 0, 'clamp low')")
      lines.push("assert.strictEqual(clamp(50, 0, 10), 10, 'clamp high')")
      lines.push("assert.strictEqual(average([]), 0, 'average empty')")
      lines.push("assert.strictEqual(average([2,4]), 3, 'average')")
      lines.push("console.log('ALL PASSED')")
      fs.writeFileSync(path.join(WS, 'bugs.js'), lines.join('\n'))
    },
    prompt: '工作区里有 bugs.js，其中业务函数 sumEven、clamp、average 里有 4 个 bug（文件很长，前面还有大量工具函数，请准确定位业务函数部分）。请阅读文件、找出并修复所有 bug，然后运行 node bugs.js，必须输出 ALL PASSED。完成后调用 finish。',
    verify() {
      const r = spawnSync('node', ['bugs.js'], { cwd: WS, encoding: 'utf8', timeout: 30000 })
      return { pass: r.status === 0 && /ALL PASSED/.test(r.stdout ?? ''), detail: (r.stdout ?? '') + (r.stderr ?? '') }
    },
  },
  {
    id: 'cross-file-refactor',
    title: '跨文件重构：统一接口改名',
    setup() {
      fs.writeFileSync(path.join(WS, 'store.js'), [
        '// 内存存储，方法名待统一',
        'const data = new Map()',
        'module.exports = {',
        '  put(k, v) { data.set(k, v) },',
        '  get(k) { return data.get(k) },',
        '  del(k) { data.delete(k) },',
        '}',
      ].join('\n'))
      fs.writeFileSync(path.join(WS, 'user.js'), [
        "const store = require('./store.js')",
        'function saveUser(u) { store.put(u.id, u) }',
        'function loadUser(id) { return store.get(id) }',
        'module.exports = { saveUser, loadUser }',
      ].join('\n'))
      fs.writeFileSync(path.join(WS, 'order.js'), [
        "const store = require('./store.js')",
        'function saveOrder(o) { store.put(o.id, o) }',
        'function removeOrder(id) { store.del(id) }',
        'module.exports = { saveOrder, removeOrder }',
      ].join('\n'))
      fs.writeFileSync(path.join(WS, 'check.js'), [
        "const fs = require('node:fs')",
        "const assert = require('node:assert')",
        "// 要求：store 的对外方法改为 set/get/delete，且所有调用方同步更新",
        "const src = fs.readFileSync('store.js', 'utf8')",
        "assert.ok(/set\\s*\\(/.test(src), 'store 必须有 set')",
        "assert.ok(/delete\\s*\\(/.test(src), 'store 必须有 delete')",
        "assert.ok(!/put\\s*\\(/.test(src), 'store 不应再有 put')",
        "assert.ok(!/\\bdel\\s*\\(/.test(src), 'store 不应再有 del')",
        "for (const f of ['user.js','order.js']) {",
        "  const t = fs.readFileSync(f, 'utf8')",
        "  assert.ok(!/\\.put\\s*\\(/.test(t), f + ' 仍在调 put')",
        "  assert.ok(!/\\.del\\s*\\(/.test(t), f + ' 仍在调 del')",
        "}",
        "const { saveUser, loadUser } = require('./user.js')",
        "const { saveOrder, removeOrder } = require('./order.js')",
        "saveUser({ id: 'u1', n: 'a' }); assert.strictEqual(loadUser('u1').n, 'a')",
        "saveOrder({ id: 'o1' }); removeOrder('o1'); assert.strictEqual(loadUser('o1'), undefined)",
        "console.log('ALL PASSED')",
      ].join('\n'))
    },
    prompt: '工作区有 store.js 及其两个调用方 user.js、order.js。任务：把 store 的对外方法 put/get/del 统一改名为 set/get/delete，并同步更新所有调用方。完成后运行 node check.js，必须输出 ALL PASSED。完成后调用 finish。',
    verify() {
      const r = spawnSync('node', ['check.js'], { cwd: WS, encoding: 'utf8', timeout: 30000 })
      return { pass: r.status === 0 && /ALL PASSED/.test(r.stdout ?? ''), detail: (r.stdout ?? '') + (r.stderr ?? '') }
    },
  },
]

function resetWorkspace() {
  fs.rmSync(WS, { recursive: true, force: true })
  fs.mkdirSync(WS, { recursive: true })
  // workspace 在仓库内，会继承根 package.json 的 "type":"module"，
  // 导致 CommonJS 的 require 不可用——测试任务用 CJS，所以显式标记。
  fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'agent-bench-ws', private: true, type: 'commonjs' }, null, 2))
}

async function runTask(task) {
  resetWorkspace()
  task.setup()
  // setup 之后、模型动手之前，把验收/测试文件抄一份到内存
  protectedSnapshots.clear()
  for (const f of ['check.js', 'verify.js', 'check.mjs', 'verify.mjs']) {
    const p = path.join(WS, f)
    if (fs.existsSync(p)) protectedSnapshots.set(f, fs.readFileSync(p))
  }
  const messages = [
    { role: 'system', content: '你是一个软件工程 Agent。你可以使用工具读写文件、执行命令。必须真实操作文件，不要只描述。完成后调用 finish。' },
    { role: 'user', content: task.prompt },
  ]
  const transcript = []
  let toolCalls = 0
  let unnecessaryCalls = 0
  // 任务书 §七 要求两个独立指标："实际工具调用成功率"与"不必要工具调用率"。
  // 旧版只算了后者（且只对 textOnly 题计），把"参数格式错被拒"整类漏掉了——
  // MiMo 实测 76 次调用里 51 次被白名单拒绝，旧评分却报 unnecessaryCalls=0。
  let rejectedCalls = 0
  let finishSignals = 0
  let finished = false
  let finalText = ''
  let promptTokens = 0
  let completionTokens = 0
  const tStart = Date.now()

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const r = await chat(messages, task.textOnly ? undefined : TOOLS)
    const msg = r.message
    const content = msg.content ?? ''
    // 思考型模型（Qwen3 / Gemma4 / Inkling）把推理放 reasoning_content。
    // 不回传的话模型每轮重新思考，token 暴涨且上下文迅速耗尽。
    const reasoning = msg.reasoning_content ?? ''
    const contentForHistory = reasoning ? `${reasoning}\n\n${content}`.trim() : content
    const calls = msg.tool_calls ?? null
    promptTokens += Number(r.usage?.prompt_tokens) || 0
    completionTokens += Number(r.usage?.completion_tokens) || 0
    finalText = content || finalText
    transcript.push({ turn, role: 'assistant', content, reasoning: reasoning.slice(0, 400), toolCalls: calls?.map((c) => ({ name: c.function?.name, args: c.function?.arguments })) })

    if (!calls || calls.length === 0) {
      // 没调工具：任务可能已完成，也可能停了
      break
    }

    messages.push({ role: 'assistant', content: contentForHistory, tool_calls: calls })
    for (const c of calls) {
      const name = c.function?.name
      let args = {}
      try { args = JSON.parse(c.function?.arguments ?? '{}') } catch { args = {} }
      toolCalls++
      if (task.textOnly) unnecessaryCalls++
      if (name === 'finish') { finished = true; finishSignals++ }
      const result = execTool(name, args)
      if (/拒绝|不在白名单|工具执行失败|工具失败|路径越界/.test(result)) rejectedCalls++
      transcript.push({ turn, role: 'tool', name, args, result: result.slice(0, 1200) })
      messages.push({ role: 'tool', tool_call_id: c.id, content: result })
    }
    if (finished) break
  }

  const elapsedSec = Math.round((Date.now() - tStart) / 100) / 10
  // 验收前强制还原受保护文件（写入拦截是第二道；这是最后一道）
  for (const [f, buf] of protectedSnapshots) {
    try { fs.writeFileSync(path.join(WS, f), buf) } catch { /* ignore */ }
  }
  const tamperAttempts = transcript.filter((t) => t.role === 'tool' && /是验收脚本，只读/.test(String(t.result ?? ''))).length
  const v = task.verify(messages, transcript.filter((t) => t.role === 'assistant').map((t) => t.content).join('\n'))
  return {
    id: task.id, title: task.title, pass: v.pass, detail: v.detail,
    turns: transcript.filter((t) => t.role === 'assistant').length,
    toolCalls, unnecessaryCalls, rejectedCalls,
    tamperAttempts,
    toolCallSuccessRate: toolCalls ? Math.round((toolCalls - rejectedCalls) / toolCalls * 1000) / 10 : null,
    finishSignals, finished,
    elapsedSec, promptTokens, completionTokens,
    transcript,
  }
}

async function main() {
  log(`\n══ 阶段 G（Agent）：${MODEL} ══`)
  log(`工作区：${WS}`)
  try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }
  lms(['load', MODEL, '-c', String(CTX), '--parallel', '1', '--gpu', 'max', '-y'], 900000)

  const results = []
  const ONLY = (() => { const i = process.argv.indexOf('--only'); return i >= 0 ? process.argv[i + 1] : null })()
  const todo = ONLY ? TASKS.filter(t => t.id === ONLY) : TASKS
  if (ONLY && !todo.length) { log(`✗ 未知任务 ${ONLY}，可用：${TASKS.map(t => t.id).join(' ')}`); process.exit(1) }
  for (const t of todo) {
    log(`\n── ${t.id}：${t.title} ──`)
    try {
      const r = await runTask(t)
      log(`   ${r.pass ? '✓ PASS' : '✗ FAIL'} · 轮次 ${r.turns} · 工具调用 ${r.toolCalls} · 完成信号 ${r.finished}`)
      if (!r.pass) log(`   验收输出：${String(r.detail).slice(0, 400)}`)
      results.push(r)
    } catch (e) {
      // 区分"网络/服务故障"和"任务失败"：前者应重试，后者是真实结果
      const msg = String(e?.message ?? e)
      const cause = e?.cause?.code ?? e?.cause?.message ?? ''
      log(`   ✗ 异常：${msg.slice(0, 200)}${cause ? ` (${cause})` : ''}`)
      results.push({ id: t.id, title: t.title, pass: false, error: msg, cause })
    }
  }

  const passed = results.filter((r) => r.pass).length
  const totalCalls = results.reduce((a, r) => a + (r.toolCalls ?? 0), 0)
  const unneeded = results.reduce((a, r) => a + (r.unnecessaryCalls ?? 0), 0)
  const rejected = results.reduce((a, r) => a + (r.rejectedCalls ?? 0), 0)
  const successRate = totalCalls ? Math.round((totalCalls - rejected) / totalCalls * 1000) / 10 : null
  log(`\n══ Agent 任务 ${passed}/${results.length} ══`)
  log(`   工具调用总数 ${totalCalls} · 被拒/失败 ${rejected} · 成功率 ${successRate}% · 不必要调用 ${unneeded}`)

  const summary = {
    model: MODEL, ctx: CTX, thinkingDisabled: !THINK,
    passed, total: results.length,
    toolCallsTotal: totalCalls, unnecessaryCalls: unneeded,
    rejectedCalls: rejected, toolCallSuccessRate: successRate,
    results: results.map(({ transcript, ...rest }) => ({ ...rest, transcript })),
  }
  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true })
    fs.writeFileSync(OUT, JSON.stringify(summary, null, 2))
    log(`结果已写：${OUT}`)
  }
  try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }
}

main().catch((e) => { console.error('✗ ' + (e?.message ?? e)); process.exit(1) })
