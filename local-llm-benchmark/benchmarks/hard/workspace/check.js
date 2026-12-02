const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

// 1) db.query 不能再要求 cb 参数被强制传入
const dbSrc = fs.readFileSync('lib/db.js', 'utf8')
assert.ok(/async\s+function\s+query|function\s+query\s*\([^)]*\)\s*{?[\s\S]{0,80}return\s+new\s+Promise/.test(dbSrc),
  'db.query 必须改成返回 Promise')

// 2) 所有 domain/*.js 必须改成 async（不接收 cb）
const domainDir = path.join('domain')
for (const f of fs.readdirSync(domainDir)) {
  const s = fs.readFileSync(path.join(domainDir, f), 'utf8')
  assert.ok(/async\s+function|=>\s*{?[\s\S]{0,20}await/.test(s), f + ' 必须改成 async/await')
  assert.ok(!/\(id, cb\)/.test(s), f + ' 不能还接收 cb 参数')
}

// 3) app/*.js 也必须改
for (const f of fs.readdirSync('app')) {
  const s = fs.readFileSync(path.join('app', f), 'utf8')
  assert.ok(/async\s+function|await/.test(s), f + ' 必须改成 async/await')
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
