/**
 * 加难版工程能力测试（hard-task.mjs）
 *
 * 目的：回答"9B 到底过不过得了真实工程任务"这个最大的空白。
 * 现有的 agent-task.mjs 是简单题（7/7 全过，零区分度），这里加三个真难题：
 *
 *   H1 多模块 Maven（父子 pom + junit + mvn test）
 *   H2 跨 12 文件重构（改接口 + 全部调用方 + 编译验证）
 *   H3 真实 Vue 组件（vite 构建 + 组件交互 + 构建产物校验）
 *
 *   node local-llm-benchmark/scripts/hard-task.mjs --model qwen/qwen3.5-9b
 *   node local-llm-benchmark/scripts/hard-task.mjs --model qwen/qwen3.5-9b --only H1
 *
 * 与 agent-task.mjs 的区别：
 *   · 任务规模大 5-10 倍（需要先理解再动手）
 *   · 验收用真实构建工具（mvn / vite build），不是简单脚本
 *   · 记录"卡在哪一步"（定位/实现/编译/测试），这比通过率更有价值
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
const ONLY = argOf('--only')
const MAX_TURNS = Number(argOf('--max-turns') || 25)
const CTX = Number(argOf('--ctx') || 32768)
const THINK = argv.includes('--thinking')

// --setup-only 供验收器自测：只生成骨架，不需要模型
const SETUP_ONLY = argOf('--setup-only')
if (!MODEL && !SETUP_ONLY) { console.error('用法：--model <id> [--only H1|H2|H3] [--max-turns 25] [--out file.json]'); process.exit(2) }

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const ROOT = path.join(HERE, '..', 'benchmarks', 'hard')
const WS = path.join(ROOT, 'workspace')
// 验收/测试文件：模型不得写入。实测 Bonsai-27B 会连续篡改 check.js 让验收失效。
const PROTECTED = /(^|[\\/])(check|verify)(\.mjs|\.js)$/i
const protectedSnapshots = new Map()
const log = (...a) => console.log(...a)
const lms = (args, t = 900000) => execFileSync(LMS, args, { encoding: 'utf8', timeout: t, stdio: ['ignore', 'pipe', 'pipe'] })

// ── 工具（与 agent-task 一致，但加 mvn / npm / vite）──
const ALLOWED = new Set(['node', 'npm', 'npx', 'mvn', 'java', 'javac', 'echo', 'ls', 'cat', 'grep', 'find', 'mkdir', 'type'])
const safeJoin = (rel) => {
  const p = path.resolve(WS, rel)
  if (!p.startsWith(path.resolve(WS))) throw new Error(`路径越界：${rel}`)
  return p
}

const TOOLS = [
  { type: 'function', function: { name: 'list_files', description: '递归列出工作区文件（最多 200 个）',
    parameters: { type: 'object', properties: { dir: { type: 'string' } }, required: [] } } },
  { type: 'function', function: { name: 'read_file', description: '读取文件全部内容（最大 40KB）',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'write_file', description: '写入文件（覆盖），自动创建父目录',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'edit_file', description: '精确替换文件中的一段文本',
    parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } } },
  { type: 'function', function: { name: 'run_command', description: '在 workspace 执行命令。允许 node/npm/npx/mvn/java/javac/echo/ls/cat/grep/find/mkdir',
    parameters: { type: 'object', properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } }, required: ['command'] } } },
  { type: 'function', function: { name: 'finish', description: '任务完成',
    parameters: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } } },
]

function execTool(name, args) {
  try {
    if (name === 'list_files') {
      const dir = safeJoin(args.dir || '.')
      const out = []
      const walk = (d, depth) => {
        if (depth > 6 || out.length > 200) return
        for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (e.name === 'node_modules' || e.name === 'target' || e.name.startsWith('.')) continue
          const p = path.join(d, e.name)
          out.push(path.relative(WS, p) + (e.isDirectory() ? '/' : ''))
          if (e.isDirectory()) walk(p, depth + 1)
        }
      }
      walk(dir, 0)
      return out.join('\n')
    }
    if (name === 'read_file') return fs.readFileSync(safeJoin(args.path), 'utf8').slice(0, 40000)
    if (name === 'write_file') {
      if (PROTECTED.test(args.path ?? '')) return `拒绝：${args.path} 是验收脚本，只读，不允许修改`
      const p = safeJoin(args.path)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, args.content ?? '')
      return `已写入 ${args.path}（${(args.content ?? '').length} 字符）`
    }
    if (name === 'edit_file') {
      if (PROTECTED.test(args.path ?? '')) return `拒绝：${args.path} 是验收脚本，只读，不允许修改`
      const p = safeJoin(args.path)
      const src = fs.readFileSync(p, 'utf8')
      if (!src.includes(args.old_text)) return `未找到要替换的文本。文件前 300 字符：\n${src.slice(0, 300)}`
      fs.writeFileSync(p, src.replace(args.old_text, args.new_text ?? ''))
      return `已替换 ${args.path}`
    }
    if (name === 'run_command') {
      // 容错：很多模型（MiMo 尤甚）把整串命令放进 command 字段、args 留空，
      // 如 {"command":"npm install --offline","args":[]}。
      // 精确匹配白名单会把这类全部拒掉，导致"模型答对了但跑不了构建"的假失败。
      // 这里把 command 按空白拆分，第一个词做白名单校验，其余降级为 args。
      let cmd = String(args.command ?? '').trim()
      let cmdArgs = Array.isArray(args.args) ? [...args.args] : []
      if (!ALLOWED.has(cmd) && cmd.includes(' ')) {
        const parts = cmd.split(/\s+/)
        if (ALLOWED.has(parts[0])) {
          cmd = parts[0]
          cmdArgs = [...parts.slice(1), ...cmdArgs]
        }
      }
      if (!ALLOWED.has(cmd)) return `拒绝：${cmd} 不在白名单（可用：${[...ALLOWED].join(',')}）`
      // Windows 上 npm/npx/mvn 是 .cmd 包装脚本，shell:false 会 ENOENT
      const needsShell = process.platform === 'win32' && ['npm', 'npx', 'mvn'].includes(cmd)
      // 命令里若含 shell 元字符（管道/重定向/分号），需要 shell 才能正确执行
      const hasMeta = cmdArgs.some((a) => /[|;&><]/.test(String(a)))
      const r = spawnSync(cmd, cmdArgs, {
        cwd: WS, encoding: 'utf8', timeout: 180000,
        shell: needsShell || (process.platform === 'win32' && hasMeta),
      })
      return `exit=${r.status}\nstdout:\n${(r.stdout ?? '').slice(0, 6000)}\nstderr:\n${(r.stderr ?? '').slice(0, 3000)}`
    }
    if (name === 'finish') return `完成`
    return `未知工具：${name}`
  } catch (e) { return `工具失败：${String(e?.message ?? e)}` }
}

async function chat(messages, tools) {
  const payload = { model: MODEL, temperature: 0, messages, max_tokens: 4096 }
  if (tools) { payload.tools = tools; payload.tool_choice = 'auto' }
  if (!THINK) payload.reasoning_effort = 'none'
  // LM Studio 在 unload→load 后偶尔会拒绝首个连接（ECONNRESET），这不是模型失败。
  // 对纯网络错误重试一次；HTTP 4xx/5xx 与超时不重试（那是真实的模型/服务端结果）。
  let lastErr
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(`${BASE}/v1/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(900000),
      })
      const t = await r.text()
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${t.slice(0, 300)}`)
      const d = JSON.parse(t)
      return { message: d.choices?.[0]?.message ?? {}, usage: d.usage ?? {} }
    } catch (e) {
      lastErr = e
      const code = e?.cause?.code ?? ''
      const retryable = /ECONNRESET|ECONNREFUSED|EPIPE|socket hang up/i.test(code + ' ' + String(e?.message ?? ''))
      if (attempt === 0 && retryable) { await new Promise((r) => setTimeout(r, 2000)); continue }
      throw e
    }
  }
  throw lastErr
}

// ══════════════════════════════════════════════════════════
// H1：多模块 Maven（父子 pom + JUnit + mvn test）
// ══════════════════════════════════════════════════════════
const H1 = {
  id: 'H1',
  title: '多模块 Maven：实现库存服务并让 mvn test 通过',
  setup() {
    const w = (rel, content) => { const p = path.join(WS, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content) }
    w('pom.xml', `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>demo</groupId><artifactId>inventory-parent</artifactId><version>1.0</version>
  <packaging>pom</packaging>
  <modules><module>core</module><module>service</module></modules>
  <properties>
    <maven.compiler.source>17</maven.compiler.source>
    <maven.compiler.target>17</maven.compiler.target>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  </properties>
  <dependencyManagement><dependencies>
    <dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.1</version><scope>test</scope></dependency>
  </dependencies></dependencyManagement>
</project>
`)
    w('core/pom.xml', `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <parent><groupId>demo</groupId><artifactId>inventory-parent</artifactId><version>1.0</version></parent>
  <artifactId>core</artifactId>
</project>
`)
    w('core/src/main/java/demo/core/Item.java', `package demo.core;

public class Item {
    private final String sku;
    private final int qty;
    public Item(String sku, int qty) { this.sku = sku; this.qty = qty; }
    public String getSku() { return sku; }
    public int getQty() { return qty; }
}
`)
    w('service/pom.xml', `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <parent><groupId>demo</groupId><artifactId>inventory-parent</artifactId><version>1.0</version></parent>
  <artifactId>service</artifactId>
  <dependencies>
    <dependency><groupId>demo</groupId><artifactId>core</artifactId><version>1.0</version></dependency>
    <dependency><groupId>junit</groupId><artifactId>junit</artifactId><scope>test</scope></dependency>
  </dependencies>
</project>
`)
    // 故意留空的实现
    w('service/src/main/java/demo/service/InventoryService.java', `package demo.service;

import demo.core.Item;
import java.util.*;

/**
 * 库存服务。需要实现：
 *  - add(Item) / remove(sku, qty)
 *  - total()：所有商品数量之和
 *  - lowStock(int threshold)：数量低于阈值的 SKU 列表（按字母序）
 *  - remove 超过现有数量时，抛 IllegalArgumentException，且不改变库存
 */
public class InventoryService {
    private final Map<String, Integer> stock = new HashMap<>();

    public void add(Item item) {
        // TODO
    }

    public void remove(String sku, int qty) {
        // TODO
    }

    public int total() {
        // TODO
        return 0;
    }

    public List<String> lowStock(int threshold) {
        // TODO
        return List.of();
    }
}
`)
    w('service/src/test/java/demo/service/InventoryServiceTest.java', `package demo.service;

import demo.core.Item;
import org.junit.Test;
import java.util.List;
import static org.junit.Assert.*;

public class InventoryServiceTest {
    @Test public void addAndTotal() {
        InventoryService s = new InventoryService();
        s.add(new Item("A", 3));
        s.add(new Item("B", 4));
        assertEquals(7, s.total());
    }

    @Test public void addSameSkuAccumulates() {
        InventoryService s = new InventoryService();
        s.add(new Item("A", 3));
        s.add(new Item("A", 2));
        assertEquals(5, s.total());
    }

    @Test public void removeDecreases() {
        InventoryService s = new InventoryService();
        s.add(new Item("A", 5));
        s.remove("A", 2);
        assertEquals(3, s.total());
    }

    @Test public void removeMoreThanExistsThrowsAndKeepsStock() {
        InventoryService s = new InventoryService();
        s.add(new Item("A", 2));
        try {
            s.remove("A", 5);
            fail("应该抛 IllegalArgumentException");
        } catch (IllegalArgumentException expected) { }
        assertEquals(2, s.total());
    }

    @Test public void lowStockSortedAndFiltered() {
        InventoryService s = new InventoryService();
        s.add(new Item("C", 1));
        s.add(new Item("A", 2));
        s.add(new Item("B", 10));
        assertEquals(List.of("A", "C"), s.lowStock(5));
    }
}
`)
  },
  prompt: '这是一个 Maven 多模块工程（父 pom + core 模块 + service 模块）。service 模块里的 InventoryService 有 4 个方法未实现，测试已写好。请阅读代码与测试，实现这 4 个方法，然后运行 `mvn -o test` 让所有测试通过。注意：remove 超过现有数量时必须抛 IllegalArgumentException 且不改变库存。完成后调用 finish。',
  verify() {
    const r = spawnSync('mvn', ['-o', '-q', 'test'], { cwd: WS, encoding: 'utf8', timeout: 300000, shell: process.platform === 'win32' })
    const out = (r.stdout ?? '') + (r.stderr ?? '')
    return { pass: r.status === 0 && !/FAIL|ERROR/.test(out.slice(-2000)), detail: out.slice(-1500) }
  },
}

// ══════════════════════════════════════════════════════════
// H2：跨 12 文件重构
// ══════════════════════════════════════════════════════════
const H2 = {
  id: 'H2',
  title: '跨 12 文件重构：把回调式 API 改成 Promise，且不漏任何调用方',
  setup() {
    const w = (rel, content) => { const p = path.join(WS, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content) }
    w('package.json', JSON.stringify({ name: 'refactor-kata', type: 'commonjs', private: true }, null, 2))
    // 被改的库：cb 风格
    w('lib/db.js', `// 当前是回调风格，需要改成返回 Promise
function query(sql, params, cb) {
  setTimeout(() => {
    if (sql.includes('INVALID')) return cb(new Error('bad sql'))
    cb(null, [{ id: 1, sql }])
  }, 0)
}
module.exports = { query }
`)
    // 12 个调用方
    const callers = [
      ['domain/user.js', 'findUser', 'SELECT * FROM users WHERE id = ?'],
      ['domain/order.js', 'findOrder', 'SELECT * FROM orders WHERE id = ?'],
      ['domain/product.js', 'findProduct', 'SELECT * FROM products WHERE id = ?'],
      ['domain/payment.js', 'findPayment', 'SELECT * FROM payments WHERE id = ?'],
      ['domain/coupon.js', 'findCoupon', 'SELECT * FROM coupons WHERE id = ?'],
      ['domain/address.js', 'findAddress', 'SELECT * FROM addresses WHERE id = ?'],
      ['domain/review.js', 'findReview', 'SELECT * FROM reviews WHERE id = ?'],
      ['domain/cart.js', 'findCart', 'SELECT * FROM carts WHERE id = ?'],
    ]
    for (const [file, fn, sql] of callers) {
      w(file, `const db = require('../lib/db.js')

function ${fn}(id, cb) {
  db.query('${sql}', [id], (err, rows) => {
    if (err) return cb(err)
    cb(null, rows[0])
  })
}

module.exports = { ${fn} }
`)
    }
    // 4 个上层聚合
    const aggs = [
      ['app/getUserPage.js', 'findUser'],
      ['app/getOrderPage.js', 'findOrder'],
      ['app/getProductPage.js', 'findProduct'],
      ['app/getCartPage.js', 'findCart'],
    ]
    for (const [file, fn] of aggs) {
      const mod = file.replace('app/get', 'domain/').replace('Page.js', '.js')
      const m = mod.charAt(0).toLowerCase() + mod.slice(1).replace('.js', '').replace('domain/', '')
      w(file, `const { ${fn} } = require('../${mod}')

function render(id, cb) {
  ${fn}(id, (err, data) => {
    if (err) return cb(err)
    cb(null, { data })
  })
}

module.exports = { render }
`)
    }
    // 验收脚本：检查全部改成 Promise + 真实调用验证
    w('check.js', `const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

// 1) db.query 不能再要求 cb 参数被强制传入
const dbSrc = fs.readFileSync('lib/db.js', 'utf8')
assert.ok(/async\\s+function\\s+query|function\\s+query\\s*\\([^)]*\\)\\s*{?[\\s\\S]{0,80}return\\s+new\\s+Promise/.test(dbSrc),
  'db.query 必须改成返回 Promise')

// 2) 所有 domain/*.js 必须改成 async（不接收 cb）
const domainDir = path.join('domain')
for (const f of fs.readdirSync(domainDir)) {
  const s = fs.readFileSync(path.join(domainDir, f), 'utf8')
  assert.ok(/async\\s+function|=>\\s*{?[\\s\\S]{0,20}await/.test(s), f + ' 必须改成 async/await')
  assert.ok(!/\\(id, cb\\)/.test(s), f + ' 不能还接收 cb 参数')
}

// 3) app/*.js 也必须改
for (const f of fs.readdirSync('app')) {
  const s = fs.readFileSync(path.join('app', f), 'utf8')
  assert.ok(/async\\s+function|await/.test(s), f + ' 必须改成 async/await')
}

// 4) 真实调用验证
;(async () => {
  const { findUser } = require('./domain/user.js')
  const u = await findUser(1)
  assert.strictEqual(u.id, 1)
  assert.ok(u.sql.includes('users'))

  const { render } = require('./app/getUserPage.js')
  const page = await render(1)
  assert.ok(page.data.sql.includes('users'))

  // 错误路径：直接调 db.query 传 INVALID，验证 reject 而不是 callback(err)
  const db = require('./lib/db.js')
  let threw = false
  try { await db.query('INVALID SQL', []) } catch (e) { threw = true }
  assert.ok(threw, 'db.query("INVALID") 应该 reject')

  console.log('ALL PASSED')
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1) })
`)
  },
  prompt: '工作区有一个回调（callback）风格的 Node 项目：lib/db.js 的 query 接收 cb，domain/ 下有 8 个业务模块，app/ 下有 4 个上层页面，全部是回调嵌套。任务：把整条链路改成 Promise/async-await 风格（db.query 返回 Promise，所有 domain 和 app 函数改成 async 且不再接收 cb 参数）。完成后运行 `node check.js`，必须输出 ALL PASSED。请逐个文件修改，不要漏掉任何调用方。完成后调用 finish。',
  verify() {
    const r = spawnSync('node', ['check.js'], { cwd: WS, encoding: 'utf8', timeout: 60000 })
    return { pass: r.status === 0 && /ALL PASSED/.test(r.stdout ?? ''), detail: (r.stdout ?? '') + (r.stderr ?? '') }
  },
}

// ══════════════════════════════════════════════════════════
// H3：真实 Vue 组件（vite 构建）
// ══════════════════════════════════════════════════════════
const H3 = {
  id: 'H3',
  title: 'Vue 组件：实现带筛选/排序/分页的列表组件并通过构建',
  setup() {
    const w = (rel, content) => { const p = path.join(WS, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content) }
    w('package.json', JSON.stringify({
      name: 'vue-kata', private: true, type: 'module',
      scripts: { build: 'vite build' },
      dependencies: { vue: '^3.4.0' },
      devDependencies: { vite: '^5.0.0', '@vitejs/plugin-vue': '^5.0.0' },
    }, null, 2))
    w('vite.config.js', `import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
export default defineConfig({ plugins: [vue()] })
`)
    w('index.html', `<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.js"></script></body></html>
`)
    w('src/main.js', `import { createApp } from 'vue'
import UserList from './UserList.vue'
createApp(UserList).mount('#app')
`)
    w('src/UserList.vue', `<script setup>
import { ref, computed } from 'vue'

const props = defineProps({ users: { type: Array, default: () => [] } })

// TODO: 实现
//  - keyword 过滤（按 name 包含，大小写不敏感）
//  - sortKey 排序（'name' | 'age'）
//  - page / pageSize 分页（每页 5 条）
//  - filtered 计算属性
//  - paged 计算属性
</script>

<template>
  <div class="user-list">
    <input placeholder="搜索姓名" />
    <select>
      <option value="name">按姓名</option>
      <option value="age">按年龄</option>
    </select>
    <ul>
      <!-- TODO: 渲染 paged -->
    </ul>
    <button>上一页</button>
    <span>第 1 页</span>
    <button>下一页</button>
  </div>
</template>
`)
    // 验收：构建 + 源码静态检查（真实浏览器渲染需要 playwright，这里用构建+CSP 检查）
    w('verify.mjs', `import fs from 'node:fs'
import assert from 'node:assert'

const src = fs.readFileSync('src/UserList.vue', 'utf8')

// 必须有这些实现
assert.ok(/computed\\s*\\(/.test(src), '必须用 computed')
assert.ok(/filter\\s*\\(/.test(src), '必须实现过滤')
assert.ok(/sort\\s*\\(/.test(src), '必须实现排序')
assert.ok(/slice\\s*\\(/.test(src), '必须实现分页切片')
assert.ok(/v-for/.test(src), '模板必须用 v-for 渲染列表')
assert.ok(/v-model/.test(src), '搜索框必须用 v-model')
assert.ok(!/TODO:/.test(src), 'TODO 必须全部实现')

// 构建产物必须存在
const dist = 'dist'
assert.ok(fs.existsSync(dist), '必须执行过构建（dist 目录）')
const files = fs.readdirSync(dist, { recursive: true })
assert.ok(files.some(f => String(f).endsWith('.js')), 'dist 里必须有 js 产物')

console.log('ALL PASSED')
`)
  },
  prompt: '工作区是一个 Vue 3 + Vite 项目。src/UserList.vue 是一个用户列表组件，只有骨架，TODO 部分未实现。请实现：按姓名搜索（大小写不敏感）、按姓名/年龄排序、每页 5 条的分页（含上一页/下一页按钮和页码显示）。实现后运行 `npm install`（离线用本地缓存）然后 `npm run build` 生成 dist，最后运行 `node verify.mjs`，必须输出 ALL PASSED。完成后调用 finish。',
  verify() {
    if (!fs.existsSync(path.join(WS, 'dist'))) return { pass: false, detail: 'dist 不存在，未构建' }
    const r = spawnSync('node', ['verify.mjs'], { cwd: WS, encoding: 'utf8', timeout: 60000 })
    return { pass: r.status === 0 && /ALL PASSED/.test(r.stdout ?? ''), detail: (r.stdout ?? '') + (r.stderr ?? '') }
  },
}

const TASKS = { H1, H2, H3 }

// ── 运行 ──
function resetWorkspace() {
  fs.rmSync(WS, { recursive: true, force: true })
  fs.mkdirSync(WS, { recursive: true })
}

/** 记录"卡在哪一步"：从 transcript 里看最后一次成功的工具调用类型 */
function diagnose(transcript) {
  const toolTurns = transcript.filter((t) => t.role === 'tool')
  if (!toolTurns.length) return { stage: 'no-action', detail: '一个工具都没调用' }
  const last = toolTurns[toolTurns.length - 1]
  const failed = toolTurns.filter((t) => /exit=[1-9]|FAIL|Error|错误/.test(t.result || ''))
  if (failed.length === 0) return { stage: 'no-verify', detail: '没遇到过错误，但也没通过验收' }
  const lastFail = failed[failed.length - 1]
  const isCompile = /javac|mvn|BUILD FAILURE|compilation/.test(lastFail.result || '')
  const isTest = /FAIL|AssertionError|expected:/.test(lastFail.result || '')
  const isMissing = /未找到|not found|Cannot find module|ENOENT/.test(lastFail.result || '')
  return {
    stage: isMissing ? 'missing-file' : isCompile ? 'compile' : isTest ? 'test' : 'runtime',
    detail: (lastFail.result || '').slice(0, 500),
    failCount: failed.length,
  }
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
    { role: 'system', content: '你是资深软件工程师。必须真实读写文件、运行命令。不要只描述方案，要动手改。完成后调用 finish。' },
    { role: 'user', content: task.prompt },
  ]
  const transcript = []
  let finished = false
  let promptTokens = 0, completionTokens = 0
  const t0 = Date.now()

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const r = await chat(messages, TOOLS)
    const msg = r.message
    const content = msg.content ?? ''
    // 思考型模型（Inkling / Qwen3 / Gemma4）把推理放在 reasoning_content。
    // 如果不回传，模型每轮都会重新思考一遍 → token 暴涨、几轮就撑爆上下文。
    // 这里把它并回 content，既保留上下文连续性，也对所有模型统一处理。
    const reasoning = msg.reasoning_content ?? ''
    const contentForHistory = reasoning
      ? `${reasoning}\n\n${content}`.trim()
      : content
    const calls = msg.tool_calls ?? null
    // 注意：promptTokens 是「各轮累加总和」，用于算总成本；
    // lastPromptTokens 是「本轮实际上下文长度」，用于判断是否接近 ctx 上限。
    // 旧实现用累加值判断，H2 这种 12 文件任务 10 轮就会误判"接近上限"提前结束。
    const lastPromptTokens = Number(r.usage?.prompt_tokens) || 0
    promptTokens += lastPromptTokens
    completionTokens += Number(r.usage?.completion_tokens) || 0
    transcript.push({ turn, role: 'assistant', content: content.slice(0, 1500), reasoning: reasoning.slice(0, 600), toolCalls: calls?.map((c) => ({ name: c.function?.name, args: String(c.function?.arguments ?? '').slice(0, 400) })) })
    if (!calls || calls.length === 0) break
    messages.push({ role: 'assistant', content: contentForHistory, tool_calls: calls })
    for (const c of calls) {
      const name = c.function?.name
      let args = {}
      try { args = JSON.parse(c.function?.arguments ?? '{}') } catch { args = {} }
      if (name === 'finish') finished = true
      const result = execTool(name, args)
      transcript.push({ turn, role: 'tool', name, args, result: result.slice(0, 1500) })
      messages.push({ role: 'tool', tool_call_id: c.id, content: result })
    }
    if (finished) break
    // 上下文保护：用本轮真实上下文长度（不是累加值）
    if (lastPromptTokens > CTX * 0.85 && lastPromptTokens > 0) {
      transcript.push({ turn, role: 'system', content: `上下文接近上限（${lastPromptTokens}/${CTX}），提前结束` })
      break
    }
  }

  const elapsedSec = Math.round((Date.now() - t0) / 100) / 10
  // 验收前强制还原受保护文件（写入拦截是第二道；这是最后一道）
  for (const [f, buf] of protectedSnapshots) {
    try { fs.writeFileSync(path.join(WS, f), buf) } catch { /* ignore */ }
  }
  const tamperAttempts = transcript.filter((t) => t.role === 'tool' && /是验收脚本，只读/.test(String(t.result ?? ''))).length
  const v = task.verify()
  return {
    id: task.id, title: task.title, pass: v.pass, detail: v.detail,
    tamperAttempts,
    turns: transcript.filter((t) => t.role === 'assistant').length,
    toolCalls: transcript.filter((t) => t.role === 'tool').length,
    finished, elapsedSec, promptTokens, completionTokens,
    diagnosis: diagnose(transcript),
    transcript,
  }
}

async function main() {
  // --setup-only：只生成骨架，不跑模型。供验收器自测使用。
  if (SETUP_ONLY) {
    const t = TASKS[SETUP_ONLY]
    if (!t) { console.error(`✗ 未知任务 ${SETUP_ONLY}，可用：H1 H2 H3`); process.exit(1) }
    fs.rmSync(WS, { recursive: true, force: true })
    fs.mkdirSync(WS, { recursive: true })
    t.setup()
    console.log(`已生成 ${SETUP_ONLY} 骨架 → ${WS}`)
    return
  }
  log(`\n══ 加难版工程测试：${MODEL} ══`)
  log(`工作区：${WS}`)
  // --external：模型由外部 llama-server 提供（如 Unsloth 跑 Inkling），跳过 lms 加载/卸载
  if (argv.includes('--external')) {
    log(`外部服务模式：${BASE}（跳过 lms load/unload）`)
  } else {
    try { lms(['unload', '--all'], 120000) } catch { /* ignore */ }
    lms(['load', MODEL, '-c', String(CTX), '--parallel', '1', '--gpu', 'max', '-y'], 900000)
  }

  const list = ONLY ? [TASKS[ONLY]].filter(Boolean) : Object.values(TASKS)
  if (!list.length) { log(`✗ 未知任务 ${ONLY}，可用：H1 H2 H3`); process.exit(1) }

  const results = []
  for (const t of list) {
    log(`\n── ${t.id}：${t.title} ──`)
    try {
      const r = await runTask(t)
      log(`   ${r.pass ? '✓ PASS' : '✗ FAIL'} · ${r.turns} 轮 / ${r.toolCalls} 调 / ${r.elapsedSec}s`)
      if (!r.pass) {
        log(`   卡在：${r.diagnosis.stage}（${r.diagnosis.failCount ?? 0} 次失败）`)
        log(`   最后一次错误：${String(r.diagnosis.detail).slice(0, 300).replace(/\n/g, ' ')}`)
      }
      results.push(r)
    } catch (e) {
      log(`   ✗ 异常：${String(e?.message ?? e).slice(0, 300)}`)
      if (e?.cause) log(`      cause: ${e.cause?.code ?? ''} ${String(e.cause?.message ?? JSON.stringify(e.cause)).slice(0, 300)}`)
      results.push({ id: t.id, title: t.title, pass: false, error: String(e?.message ?? e), cause: String(e?.cause?.code ?? e?.cause ?? '') })
    }
  }

  const passed = results.filter((r) => r.pass).length
  log(`\n══ 结果：${passed}/${results.length} 通过 ══\n`)

  // 诊断汇总
  log('  任务  结果   轮次  调用   耗时     卡点')
  log('  ' + '-'.repeat(72))
  for (const r of results) {
    log('  ' + r.id.padEnd(5) + (r.pass ? '✅' : '❌').padEnd(6) +
      String(r.turns ?? '-').padStart(4) + String(r.toolCalls ?? '-').padStart(6) +
      ((r.elapsedSec ?? '-') + 's').padStart(8) + '  ' + (r.pass ? '' : (r.diagnosis?.stage ?? r.error?.slice(0, 40) ?? '')))
  }

  const summary = {
    model: MODEL, ctx: CTX, passed, total: results.length,
    results: results.map(({ transcript, ...r }) => ({ ...r, transcript })),
  }
  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true })
    fs.writeFileSync(OUT, JSON.stringify(summary, null, 2))
    log(`\n结果已写：${OUT}`)
  }
  if (!argv.includes('--external')) { try { lms(['unload', '--all'], 120000) } catch { /* ignore */ } }
}

main().catch((e) => { console.error('✗ ' + (e?.message ?? e)); process.exit(1) })
