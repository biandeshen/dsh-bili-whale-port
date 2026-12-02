/**
 * 验收器自测：用手工正确解验证 H1/H2/H3 的验收逻辑不会误判。
 *
 * 这是元测试 —— 如果验收器本身有 bug，模型再强也过不了，
 * 那测出来的"9B 不行"就是假结论。
 *
 *   node local-llm-benchmark/scripts/selftest-verifiers.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const WS = path.join(HERE, '..', 'benchmarks', 'hard', 'workspace')

const w = (rel, content) => {
  const p = path.join(WS, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
}
const reset = () => { fs.rmSync(WS, { recursive: true, force: true }); fs.mkdirSync(WS, { recursive: true }) }

/** 从 hard-task.mjs 里提取某个 task 的 setup 源码，避免重复维护 */
function extractSetup(taskId) {
  const src = fs.readFileSync(path.join(HERE, 'hard-task.mjs'), 'utf8')
  const startMark = `const ${taskId} = {`
  const s = src.indexOf(startMark)
  if (s < 0) throw new Error(`找不到 ${taskId}`)
  const setupStart = src.indexOf('  setup() {', s)
  const setupEnd = src.indexOf('\n  },\n  prompt:', setupStart)
  return src.slice(setupStart, setupEnd)
}

const results = []

// ══════════ H2：跨文件重构 ══════════
{
  reset()
  w('package.json', JSON.stringify({ name: 'refactor-kata', type: 'commonjs', private: true }, null, 2))
  w('lib/db.js', [
    'function query(sql, params) {',
    '  return new Promise((resolve, reject) => {',
    '    setTimeout(() => {',
    "      if (sql.includes('INVALID')) return reject(new Error('bad sql'))",
    '      resolve([{ id: 1, sql }])',
    '    }, 0)',
    '  })',
    '}',
    'module.exports = { query }',
  ].join('\n'))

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
    w(file, [
      "const db = require('../lib/db.js')",
      '',
      'async function ' + fn + '(id) {',
      "  const rows = await db.query('" + sql + "', [id])",
      '  return rows[0]',
      '}',
      '',
      'module.exports = { ' + fn + ' }',
    ].join('\n'))
  }
  const aggs = [
    ['app/getUserPage.js', 'findUser', 'domain/user.js'],
    ['app/getOrderPage.js', 'findOrder', 'domain/order.js'],
    ['app/getProductPage.js', 'findProduct', 'domain/product.js'],
    ['app/getCartPage.js', 'findCart', 'domain/cart.js'],
  ]
  for (const [file, fn, mod] of aggs) {
    w(file, [
      "const { " + fn + " } = require('../" + mod + "')",
      '',
      'async function render(id) {',
      '  const data = await ' + fn + '(id)',
      '  return { data }',
      '}',
      '',
      'module.exports = { render }',
    ].join('\n'))
  }

  // 提取 check.js 原文
  const src = fs.readFileSync(path.join(HERE, 'hard-task.mjs'), 'utf8')
  const a = src.indexOf("w('check.js', `")
  const b = src.indexOf("`)\n  },\n  prompt:", a)
  const checkSrc = src.slice(a + "w('check.js', `".length, b)
    .replace(/\\\\/g, '\\')
    .replace(/\\`/g, '`')
  w('check.js', checkSrc)

  const r = spawnSync('node', ['check.js'], { cwd: WS, encoding: 'utf8', timeout: 60000 })
  const ok = r.status === 0 && /ALL PASSED/.test(r.stdout || '')
  results.push({ task: 'H2', ok, detail: ok ? '' : ((r.stdout || '') + (r.stderr || '')).slice(0, 600) })
}

// ══════════ H1：多模块 Maven ══════════
{
  reset()
  // 用 hard-task 的 --setup-only 生成骨架（比在进程内 eval 可靠）
  const gen = spawnSync('node', [path.join(HERE, 'hard-task.mjs'), '--setup-only', 'H1'], { encoding: 'utf8', timeout: 60000 })
  if (gen.status !== 0) throw new Error('H1 setup 失败: ' + (gen.stderr || gen.stdout))

  // 写入正确实现
  w('service/src/main/java/demo/service/InventoryService.java', [
    'package demo.service;',
    '',
    'import demo.core.Item;',
    'import java.util.*;',
    'import java.util.stream.*;',
    '',
    'public class InventoryService {',
    '    private final Map<String, Integer> stock = new HashMap<>();',
    '',
    '    public void add(Item item) {',
    '        stock.merge(item.getSku(), item.getQty(), Integer::sum);',
    '    }',
    '',
    '    public void remove(String sku, int qty) {',
    '        int have = stock.getOrDefault(sku, 0);',
    '        if (qty > have) throw new IllegalArgumentException("库存不足");',
    '        stock.put(sku, have - qty);',
    '    }',
    '',
    '    public int total() {',
    '        return stock.values().stream().mapToInt(Integer::intValue).sum();',
    '    }',
    '',
    '    public List<String> lowStock(int threshold) {',
    '        return stock.entrySet().stream()',
    '            .filter(e -> e.getValue() < threshold)',
    '            .map(Map.Entry::getKey)',
    '            .sorted()',
    '            .collect(Collectors.toList());',
    '    }',
    '}',
  ].join('\n'))

  const r = spawnSync('mvn', ['-o', '-q', 'test'], { cwd: WS, encoding: 'utf8', timeout: 300000, shell: process.platform === 'win32' })
  const out = (r.stdout || '') + (r.stderr || '')
  const ok = r.status === 0 && !/FAIL|ERROR/.test(out.slice(-2000))
  results.push({ task: 'H1', ok, detail: ok ? '' : out.slice(-800) })
}

// ══════════ H3：Vue 组件 ══════════
{
  reset()
  // 手写骨架（与 hard-task 的 H3 setup 一致）
  w('package.json', JSON.stringify({
    name: 'vue-kata', private: true, type: 'module',
    scripts: { build: 'vite build' },
    dependencies: { vue: '^3.4.0' },
    devDependencies: { vite: '^5.0.0', '@vitejs/plugin-vue': '^5.0.0' },
  }, null, 2))
  w('vite.config.js', [
    "import { defineConfig } from 'vite'",
    "import vue from '@vitejs/plugin-vue'",
    "export default defineConfig({ plugins: [vue()] })",
  ].join('\n'))
  w('index.html', '<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.js"></script></body></html>')
  w('src/main.js', [
    "import { createApp } from 'vue'",
    "import UserList from './UserList.vue'",
    "createApp(UserList).mount('#app')",
  ].join('\n'))

  // 正确实现
  w('src/UserList.vue', [
    '<script setup>',
    "import { ref, computed } from 'vue'",
    '',
    "const props = defineProps({ users: { type: Array, default: () => [] } })",
    '',
    "const keyword = ref('')",
    "const sortKey = ref('name')",
    'const page = ref(1)',
    'const pageSize = 5',
    '',
    'const filtered = computed(() => {',
    '  const k = keyword.value.toLowerCase()',
    '  return props.users',
    "    .filter(u => u.name.toLowerCase().includes(k))",
    '    .sort((a, b) => sortKey.value === "age" ? a.age - b.age : a.name.localeCompare(b.name))',
    '})',
    '',
    'const totalPages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))',
    'const paged = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize))',
    '</script>',
    '',
    '<template>',
    '  <div class="user-list">',
    '    <input v-model="keyword" placeholder="搜索姓名" />',
    '    <select v-model="sortKey">',
    '      <option value="name">按姓名</option>',
    '      <option value="age">按年龄</option>',
    '    </select>',
    '    <ul>',
    '      <li v-for="u in paged" :key="u.name">{{ u.name }} ({{ u.age }})</li>',
    '    </ul>',
    '    <button @click="page = Math.max(1, page - 1)">上一页</button>',
    '    <span>第 {{ page }} / {{ totalPages }} 页</span>',
    '    <button @click="page = Math.min(totalPages, page + 1)">下一页</button>',
    '  </div>',
    '</template>',
  ].join('\n'))

  // 写 verify.mjs
  const hsrc = fs.readFileSync(path.join(HERE, 'hard-task.mjs'), 'utf8')
  const va = hsrc.indexOf("w('verify.mjs', `")
  const vb = hsrc.indexOf("`)\n  },\n  prompt:", va)
  const verifySrc = hsrc.slice(va + "w('verify.mjs', `".length, vb).replace(/\\\\/g, '\\').replace(/\\`/g, '`')
  w('verify.mjs', verifySrc)

  // 构建：用 npx vite（本地缓存）
  const SH = process.platform === 'win32'
  const inst = spawnSync('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: WS, encoding: 'utf8', timeout: 300000, shell: SH })
  const build = spawnSync('npm', ['run', 'build'], { cwd: WS, encoding: 'utf8', timeout: 300000, shell: SH })
  const vr = spawnSync('node', ['verify.mjs'], { cwd: WS, encoding: 'utf8', timeout: 60000 })
  const ok = build.status === 0 && vr.status === 0 && /ALL PASSED/.test(vr.stdout || '')
  results.push({
    task: 'H3', ok,
    detail: ok ? '' : `install=${inst.status} build=${build.status} verify=${vr.status}\n` +
      ((build.stderr || '') + (vr.stdout || '') + (vr.stderr || '')).slice(0, 800),
  })
}

// ══════════ 汇总 ══════════
console.log('\n验收器自测结果：')
for (const r of results) {
  console.log(`  ${r.task}  ${r.ok ? '✅ 验收器正确' : '❌ 验收器有误'}`)
  if (!r.ok && r.detail) console.log('     ' + r.detail.replace(/\n/g, '\n     '))
}
const bad = results.filter((r) => !r.ok)
console.log(`\n${bad.length ? '✗ ' + bad.length + ' 个验收器有问题，必须先修' : '✓ 全部验收器正确'}`)
process.exit(bad.length ? 1 : 0)
