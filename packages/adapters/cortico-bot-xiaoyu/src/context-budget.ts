/**
 * 阶段预算与当前端点物理窗口的对齐（2026-11-21 主人点出"要允许不同供应商不同预算"）。
 *
 * **为什么需要这一层**：`config.context.maxTokens` 是部署级的、全局唯一的一个数
 * （宿主配置只支持扁平标量，见 src/core/config-schema.ts:145 起的 coerceGroupValues，
 * 嵌套 object 是只读的）。它天然无法表达"mimo 500k、本地 150k"。
 *
 * 但真值其实**已经分开存了**：每个端点在自己的 `providers/<name>/config.json`
 * 里有 `spec.contextWindow`（手动上限）与 `spec.maxTokens`（输出上限），
 * 宿主把它们取小、再减掉输出得到 `hardTokens`，通过 `sessionInfo().hardTokens` 暴露给她
 * （宿主 src/core/types.ts:507）。所以不需要再存一份"per-provider 预算"，
 * 只需要**把配置预算跟这个事实取小**。
 *
 * 反面教材（就是这段代码要防的现场）：
 *   配置预算 500000 是给 mimo（窗口 1M）设的；换到本地 160k 模型后它一个字没变，
 *   软预警线 425000 永远够不到 → 她不预警、不交接 → 一路顶到上游报错。
 *   而"顶到上游报错"这条路在 LM Studio 上是坏的（超限回 500，宿主认不出，见任务 105）。
 *
 * 三条约定：
 *   · 配置值**不改写**：换回大窗口端点立刻恢复原值
 *   · 只取小、不放大：物理窗口更大时不把预算抬到主人没设过的高度
 *   · 不知道就不装作知道：物理上限读不到时标 `physicalKnown: false`，交给上层决定怎么说
 */

/** 配置缺失或非法时的阶段预算兜底（与 context-config.ts 的默认值一致）。 */
export const FALLBACK_MAX_TOKENS = 64_000

export interface BudgetInput {
  /** 部署配置里的阶段预算（`context.maxTokens`），可能是脏值。 */
  configured: unknown
  /** 当前端点真实可用输入上限（`sessionInfo().hardTokens`）：窗口减输出上限。null = 不知道。 */
  physical: number | null
  /** 软预警比例（`context.softRatio`）。 */
  softRatio: number
}

export interface EffectiveBudget {
  /** 实际拿来算软阈值与交接的预算。 */
  effective: number
  /** 软预警线（已保证不超过 effective）。 */
  soft: number
  /** 配置值是否被物理上限压低。 */
  clamped: boolean
  /** 物理上限是否已知。false 表示 `clamped: false` 只是"不知道"，不是"确实没超"。 */
  physicalKnown: boolean
  /** 配置值是否非法、已退回默认。 */
  fellBack: boolean
  /** 输入预算 <= 0：这条通道根本跑不了（窗口小于输出上限）。 */
  unusable: boolean
  /** 配置值本身（已规整：非法时为默认值）。 */
  configured: number
}

function finitePositive(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * 把配置预算对齐到当前端点的物理上限。
 *
 * 注意 `physical` 传 `null` 与传 `0` 含义不同：
 *   · `null` = 宿主不知道窗口（不猜，照配置走）
 *   · `0`    = 窗口减输出后没有可用输入预算（这条通道不可用，要明说）
 */
export function effectiveBudget(input: BudgetInput): EffectiveBudget {
  const configuredRaw = finitePositive(input.configured)
  const fellBack = configuredRaw === null
  const configured = configuredRaw ?? FALLBACK_MAX_TOKENS

  const ratio = finitePositive(input.softRatio) ?? 0.85
  const softOf = (budget: number) => Math.min(budget, Math.round(budget * ratio))

  // 物理上限：undefined/非法 → 当作未知；0 是有效值（不可用）
  const physicalKnown = input.physical !== null && input.physical !== undefined && Number.isFinite(Number(input.physical))
  const physical = physicalKnown ? Math.max(0, Math.floor(Number(input.physical))) : null

  if (physical === null) {
    return {
      effective: configured,
      soft: softOf(configured),
      clamped: false,
      physicalKnown: false,
      fellBack,
      unusable: false,
      configured,
    }
  }
  if (physical === 0) {
    return { effective: 0, soft: 0, clamped: true, physicalKnown: true, fellBack, unusable: true, configured }
  }
  const effective = Math.min(configured, physical)
  return {
    effective,
    soft: softOf(effective),
    clamped: physical < configured,
    physicalKnown: true,
    fellBack,
    unusable: false,
    configured,
  }
}
