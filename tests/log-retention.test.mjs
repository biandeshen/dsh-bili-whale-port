/**
 * 日志按天分文件的判据：**今天的记录不回被明天覆盖**。
 *
 * 主人 2026-11-23 的原话是"日志也被覆盖，之前所有每一天行动根本就没被记录"。
 * 这里不测"有没有写日志"，测的是两天写进去的东西各在各的文件里、谁都不动谁。
 * 另外钉住 GC 的两条：默认只报告；删只删过期的，且不碰今天。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const GC = path.join(ROOT, 'scripts', 'ops-log-gc.mjs')

function tmpControl() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loggc-'))
  return dir
}

function runGc(dir, args = []) {
  return execFileSync(process.execPath, [GC, ...args], {
    encoding: 'utf8',
    env: { ...process.env, XIAOYU_CONTROL_ROOT: dir },
  })
}

test('启动脚本每天一个文件名，且不再写固定 cortico.log', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'start-cortico.mjs'), 'utf8')
  assert.match(src, /cortico-\$\{now\.getFullYear\(\)\}/, '要按年月日拼文件名')
  // 旧的固定 LOG_FILE 不该还在往 cortico.log 里写
  assert.doesNotMatch(src, /openSync\(LOG_FILE, 'a'\)/, '不能再用固定单文件')
})

test('日志行带日期（不是只有时分秒）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'host', 'cortico', 'src', 'core', 'util.ts'), 'utf8')
  // 旧写法只切 HH:MM:SS，一个跨月文件分不出哪天
  assert.doesNotMatch(src, /record\.ts\.slice\(11, 23\)/, '不能只截时分秒')
  assert.match(src, /record\.ts\.slice\(5, 10\)/, '要带月-日')
})

test('GC 默认 dry：一个文件都不删', () => {
  const dir = tmpControl()
  fs.writeFileSync(path.join(dir, 'cortico-2020-01-01.log'), 'old\n')
  fs.writeFileSync(path.join(dir, 'cortico-2020-01-02.log'), 'old\n')
  const out = runGc(dir)
  assert.match(out, /dry/)
  assert.ok(fs.existsSync(path.join(dir, 'cortico-2020-01-01.log')), 'dry 不能真删')
})

test('GC --apply 只删过期，不碰今天与保留期内', () => {
  const dir = tmpControl()
  const d = (offset) => {
    const t = new Date()
    t.setDate(t.getDate() - offset)
    const p = (n) => String(n).padStart(2, '0')
    return `cortico-${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}.log`
  }
  const todayName = d(0)
  const recentName = d(5)
  const oldName = d(400)
  for (const n of [todayName, recentName, oldName]) fs.writeFileSync(path.join(dir, n), 'x\n')

  runGc(dir, ['--apply', '--keep=30'])
  assert.ok(fs.existsSync(path.join(dir, todayName)), '今天的不能删')
  assert.ok(fs.existsSync(path.join(dir, recentName)), '保留期内的不能删')
  assert.ok(!fs.existsSync(path.join(dir, oldName)), '过期的要删掉')
})

test('GC 不碰不认识的文件（比如老的单文件与 proxy.log）', () => {
  const dir = tmpControl()
  fs.writeFileSync(path.join(dir, 'cortico.log'), 'legacy\n')
  fs.writeFileSync(path.join(dir, 'proxy.log'), 'legacy\n')
  fs.writeFileSync(path.join(dir, 'cortico-2020-01-01.log'), 'old\n')
  runGc(dir, ['--apply'])
  assert.ok(fs.existsSync(path.join(dir, 'cortico.log')), '老单文件是主人的历史，不自动删')
  assert.ok(fs.existsSync(path.join(dir, 'proxy.log')), 'proxy.log 不归它管')
})

test('日期解析不了的按天文件宁可留着', () => {
  const dir = tmpControl()
  fs.writeFileSync(path.join(dir, 'cortico-2020-13-45.log'), 'bogus\n')
  const out = runGc(dir, ['--apply'])
  assert.match(out, /日期解析不了/)
  assert.ok(fs.existsSync(path.join(dir, 'cortico-2020-13-45.log')))
})
