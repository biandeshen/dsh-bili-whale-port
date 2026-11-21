// 阶段预算必须先跟当前端点的真实窗口对齐（2026-11-21 主人点出"要允许不同供应商不同预算"）。
//
// 现场：`config.context.maxTokens = 500000` 是给 mimo（窗口 1M）设的。
// 把手上的 provider 换成本地 160k 的模型之后，这个值**一个字没变**：
//   软预警线 = 500000 × 0.85 = 425000，而模型只装得下 ~151k 输入
//   → 软阈值永远够不到 → 她不预警、不主动交接
//   → 一路顶到上游 400/500 报错才停（LM Studio 回的还是 500，宿主连"超限"都认不出，见任务 105）
//
// 判据：**生效预算 = min(配置预算, 物理上限)**。配置值留着不动（换回 mimo 立刻恢复 500k），
// 但拿它跟"当前端点实际能装多少"取小；两者不一致时必须有话说，不许静默。
import test from 'node:test'
import assert from 'node:assert/strict'
import { effectiveBudget } from '../packages/adapters/cortico-bot-xiaoyu/src/context-budget.ts'

test('本地小窗口：配置 500k 被压到物理上限，而不是照着 500k 算软阈值', () => {
  const b = effectiveBudget({ configured: 500_000, physical: 151_552, softRatio: 0.85 })
  assert.equal(b.effective, 151_552)
  assert.equal(b.clamped, true)
  assert.equal(b.soft, Math.round(151_552 * 0.85), '软阈值要按压过之后的预算算')
})

test('大窗口端点（mimo 1M）：配置 500k 更小，就用配置值，不放大', () => {
  const b = effectiveBudget({ configured: 500_000, physical: 1_040_384, softRatio: 0.85 })
  assert.equal(b.effective, 500_000)
  assert.equal(b.clamped, false, '物理上限更大时不该把预算抬上去——那是主人自己定的阶段目标')
})

test('物理上限未知（窗口探测不到）：不猜，退回配置值并标记', () => {
  const b = effectiveBudget({ configured: 64_000, physical: null, softRatio: 0.85 })
  assert.equal(b.effective, 64_000)
  assert.equal(b.clamped, false)
  assert.equal(b.physicalKnown, false, '要能区分"没超"和"不知道有没有超"')
})

test('配置值本身不合法（0 / NaN / 负数）：退回默认，不把 0 当成预算', () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const b = effectiveBudget({ configured: bad, physical: 100_000, softRatio: 0.85 })
    assert.equal(b.effective, 64_000, `configured=${bad} 应退回默认 64000`)
    assert.equal(b.fellBack, true)
  }
})

test('物理上限比输出上限还小时（窗口 8k、输出 8k）：不当成 0 预算，按不可用报', () => {
  const b = effectiveBudget({ configured: 64_000, physical: 0, softRatio: 0.85 })
  assert.equal(b.effective, 0, '没有可用输入预算就是 0')
  assert.equal(b.unusable, true, '要能报"这条通道根本跑不了"，而不是安静地按 0 算')
})

test('软阈值永远不超过生效预算（softRatio 写错 1.5 也不许越过）', () => {
  const b = effectiveBudget({ configured: 100_000, physical: 100_000, softRatio: 1.5 })
  assert.ok(b.soft <= b.effective, `soft=${b.soft} 不该超过 effective=${b.effective}`)
})
