/**
 * 成本硬闸的配置组（2026-11-23，主人："成本、成本什么的没有拦住"）。
 *
 * 为什么要有这一组：成本页以前只**显示**花了多少，没有任何一处因为它超了而拒绝发请求。
 * 11-06 那一天 3211 次调用 / 517.5M 输入 token / 89 次 402，中间零拦截。
 * 显示不是闸门。
 *
 * 三条上限，写在这里就能在「配置」页签直接改，改完下一轮生效（现读，不重启）：
 *   · `budget.dailyTokens`      —— 当日总 token 上限，到了就不发
 *   · `budget.perRequestTokens` —— 单次请求输入上限，防"一次性 70 万"
 *   · `budget.stopAfterFailures` —— 上游连续 N 次拒绝（402/429 类）就停，等主人处理
 *
 * 0 = 不限。默认值给的是"个人陪伴"够用又不至于一天烧掉一个月的量。
 */

import type { BudgetCaps } from '../../../capabilities/cap-state-rhythm/src/spend-cap.ts'
import { DEFAULT_CAPS } from '../../../capabilities/cap-state-rhythm/src/spend-cap.ts'

/** 默认：日 300 万 tok / 单次 40 万 tok / 连败 3 次停。 */
export const XIAOYU_BUDGET_DEFAULTS: Required<BudgetCaps> = { ...DEFAULT_CAPS }

export interface XiaoyuBudgetConfigGroup {
  id: string
  owner: 'core' | 'persona' | `world:${string}` | `provider:${string}`
  schema: {
    type: 'object'
    title: string
    description?: string
    properties: Record<string, unknown>
  }
}

export function budgetConfigGroup(id: string): XiaoyuBudgetConfigGroup {
  return {
    id,
    owner: 'persona',
    schema: {
      type: 'object',
      title: '花多少就停',
      description:
        '这三条是**硬闸**：到了线就真的不发请求，不是只提醒。'
        + '以前只有提醒，11-06 一天烧了 5.2 亿输入 token 也没被拦。0 = 不限。',
      properties: {
        'budget.dailyTokens': {
          type: 'integer',
          title: '每天最多花多少 token',
          minimum: 0,
          maximum: 1_000_000_000,
          multipleOf: 10000,
          default: XIAOYU_BUDGET_DEFAULTS.dailyTokens,
          'x-suffix': 'tok',
          'x-hot': true,
          description:
            '输入+输出合计。到了这个数，当天就不再发模型请求——她会安静下来，'
            + '日志与成本页会写明"到日预算了"。0 = 不限。',
        },
        'budget.perRequestTokens': {
          type: 'integer',
          title: '单次请求最多发多少 token',
          minimum: 0,
          maximum: 2_000_000,
          multipleOf: 1000,
          default: XIAOYU_BUDGET_DEFAULTS.perRequestTokens,
          'x-suffix': 'tok',
          'x-hot': true,
          description:
            '一次请求的输入估算超过这个数就不发。挡的是"整本历史一次塞进去"那种事故。0 = 不限。',
        },
        'budget.stopAfterFailures': {
          type: 'integer',
          title: '上游连续拒绝几次就停',
          minimum: 0,
          maximum: 50,
          default: XIAOYU_BUDGET_DEFAULTS.stopAfterFailures,
          'x-suffix': '次',
          'x-hot': true,
          description:
            '402/429/412 这类"上游把门关了"连续出现这么多次就不再试。'
            + '欠费不会自己好，继续试只是空转（上面那张"心跳退避"仍照常工作）。0 = 不限。',
        },
      },
    },
  }
}

/** 从部署配置读现值；缺的走默认。 */
export function readBudgetCaps(cfg: unknown): Required<BudgetCaps> {
  const c = (cfg ?? {}) as Record<string, unknown>
  const num = (key: string, fallback: number): number => {
    const v = Number(c[key])
    return Number.isFinite(v) && v >= 0 ? v : fallback
  }
  return {
    dailyTokens: num('dailyTokens', XIAOYU_BUDGET_DEFAULTS.dailyTokens),
    perRequestTokens: num('perRequestTokens', XIAOYU_BUDGET_DEFAULTS.perRequestTokens),
    stopAfterFailures: num('stopAfterFailures', XIAOYU_BUDGET_DEFAULTS.stopAfterFailures),
  }
}
