const fs = require('node:fs')
const assert = require('node:assert')
// 要求：store 的对外方法改为 set/get/delete，且所有调用方同步更新
const src = fs.readFileSync('store.js', 'utf8')
assert.ok(/set\s*\(/.test(src), 'store 必须有 set')
assert.ok(/delete\s*\(/.test(src), 'store 必须有 delete')
assert.ok(!/put\s*\(/.test(src), 'store 不应再有 put')
assert.ok(!/\bdel\s*\(/.test(src), 'store 不应再有 del')
for (const f of ['user.js','order.js']) {
  const t = fs.readFileSync(f, 'utf8')
  assert.ok(!/\.put\s*\(/.test(t), f + ' 仍在调 put')
  assert.ok(!/\.del\s*\(/.test(t), f + ' 仍在调 del')
}
const { saveUser, loadUser } = require('./user.js')
const { saveOrder, removeOrder } = require('./order.js')
saveUser({ id: 'u1', n: 'a' }); assert.strictEqual(loadUser('u1').n, 'a')
saveOrder({ id: 'o1' }); removeOrder('o1'); assert.strictEqual(loadUser('o1'), undefined)
console.log('ALL PASSED')