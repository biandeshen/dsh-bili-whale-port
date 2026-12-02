/**
 * 成本硬闸的判据：**到线就不发**，不是"提醒一下"。
 *
 * 主人 2026-11-23 的原话是"成本根本没拦住"。11-06 一天 517.5M 输入 token、89 次 402，
 * 全程零拒绝。这里每条都在问：给定这样一份账，下一次请求到底通过了没有。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decideSpend, readSpend, DEFAULT_CAPS } from '../packages/capabilities/cap-state-rhythm/src/spend-cap.ts'

/** 造一份 usage.jsonl；rows = [{at, input, output, status, provider}] */
function usageDir(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-'))
  const data = path.join(dir, 'data')
  fs.mkdirSync(data, { recursive: true })
  const lines = rows.map((r) => JSON.stringify({
    attempt: {
      startedAt: r.at,
      status: r.status ?? 200,
      origin: { instance: r.provider ?? 'mimo', module: 'openai-responses-compat' },
      meters: { input: r.input ?? 0, output: r.output ?? 0 },
    },
    ts: r.at,
  }))
  fs.writeFileSync(path.join(data, 'usage.jsonl'), lines.join('\n') + '\n')
  return data
}

const now = new Date('2026-11-23T12:00:00+08:00').getTime()
const todayIso = (h) => new Date(new Date('2026-11-23T00:00:00+08:00').getTime() + h * 3600_000).toISOString()

test('日预算：今天已花到线 → 拒绝', () => {
  const data = usageDir([{ at: todayIso(1), input: 2_000_000, output: 100_000 }])
  const d = decideSpend({
    dataDir: data, requestTokens: 5000, now,
    caps: { dailyTokens: 2_000_000, perRequestTokens: 0, stopAfterFailures: 0 },
  })
  assert.equal(d.allow, false)
  assert.match(d.reason, /日预算/)
})

test('日预算没到线 → 放行', () => {
  const data = usageDir([{ at: todayIso(1), input: 100_000, output: 10_000 }])
  const d = decideSpend({
    dataDir: data, requestTokens: 5000, now,
    caps: { dailyTokens: 2_000_000, perRequestTokens: 0, stopAfterFailures: 0 },
  })
  assert.equal(d.allow, true)
})

test('单次上限：这次要发 70 万 → 拒绝（挡的就是 11-06 那种一次性巨型请求）', () => {
  const data = usageDir([])
  const d = decideSpend({
    dataDir: data, requestTokens: 700_000, now,
    caps: { dailyTokens: 0, perRequestTokens: 400_000, stopAfterFailures: 0 },
  })
  assert.equal(d.allow, false)
  assert.match(d.reason, /单次上限/)
})

test('连败停机：连续 3 次 402 → 拒绝，即使今天一个 token 都没花', () => {
  const data = usageDir([
    { at: todayIso(1), status: 402 },
    { at: todayIso(2), status: 402 },
    { at: todayIso(3), status: 402 },
  ])
  const d = decideSpend({
    dataDir: data, requestTokens: 100, now,
    caps: { dailyTokens: 0, perRequestTokens: 0, stopAfterFailures: 3 },
  })
  assert.equal(d.allow, false)
  assert.match(d.reason, /连续 3 次/)
})

test('连败后成功一次 → 计数清零，重新放行', () => {
  const data = usageDir([
    { at: todayIso(1), status: 402 },
    { at: todayIso(2), status: 402 },
    { at: todayIso(3), status: 402 },
    { at: todayIso(4), status: 200 },
    { at: todayIso(5), status: 402 },
  ])
  const d = decideSpend({
    dataDir: data, requestTokens: 100, now,
    caps: { dailyTokens: 0, perRequestTokens: 0, stopAfterFailures: 3 },
  })
  assert.equal(d.allow, true, '成功一次之后只有 1 次连续失败，不该停')
})

test('昨天的花费不算进今天（但昨天的 402 会算进连败——欠费不会过零点就好）', () => {
  const yesterday = new Date(new Date('2026-11-22T03:00:00+08:00').toISOString()).toISOString()
  const data = usageDir([
    { at: yesterday, input: 900_000, output: 0 },
    { at: todayIso(1), input: 10_000, output: 0 },
  ])
  const s = readSpend({ dataDir: data, now })
  assert.equal(s.usedToday, 10_000, '只数今天')
  const d = decideSpend({
    dataDir: data, requestTokens: 100, now,
    caps: { dailyTokens: 500_000, perRequestTokens: 0, stopAfterFailures: 0 },
  })
  assert.equal(d.allow, true)
})

test('快到线时仍放行，但把"会超"说出来（留前兆，不是默默撞线）', () => {
  const data = usageDir([{ at: todayIso(1), input: 950_000, output: 0 }])
  const d = decideSpend({
    dataDir: data, requestTokens: 100_000, now,
    caps: { dailyTokens: 1_000_000, perRequestTokens: 0, stopAfterFailures: 0 },
  })
  assert.equal(d.allow, true)
  assert.match(d.reason, /超过日预算/)
})

test('端点隔离：换端点后不被上一个端点的花费吓住', () => {
  const data = usageDir([
    { at: todayIso(1), input: 5_000_000, output: 0, provider: 'mimo' },
    { at: todayIso(2), input: 1000, output: 0, provider: 'lmstudio' },
  ])
  const s = readSpend({ dataDir: data, now, provider: 'lmstudio' })
  assert.equal(s.usedToday, 1000, '只数 lmstudio 的')
})

test('账文件不存在 = 0 花费，放行（不把"没账"当"超支"）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-empty-'))
  const data = path.join(dir, 'data')
  fs.mkdirSync(data, { recursive: true })
  const d = decideSpend({ dataDir: data, requestTokens: 1000, now })
  assert.equal(d.usedToday, 0)
  assert.equal(d.allow, true)
})

test('0 = 不限：把三条都关掉就永远放行', () => {
  const data = usageDir([{ at: todayIso(1), input: 100_000_000, output: 0, status: 402 }])
  const d = decideSpend({
    dataDir: data, requestTokens: 5_000_000, now,
    caps: { dailyTokens: 0, perRequestTokens: 0, stopAfterFailures: 0 },
  })
  assert.equal(d.allow, true)
})

test('默认值存在且保守（不会默认关掉护栏）', () => {
  assert.ok(DEFAULT_CAPS.dailyTokens > 0 && DEFAULT_CAPS.dailyTokens <= 10_000_000)
  assert.ok(DEFAULT_CAPS.perRequestTokens > 0 && DEFAULT_CAPS.perRequestTokens <= 1_000_000)
  assert.ok(DEFAULT_CAPS.stopAfterFailures > 0 && DEFAULT_CAPS.stopAfterFailures <= 10)
})
