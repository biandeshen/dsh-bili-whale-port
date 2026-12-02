/**
 * 成本硬闸：达到上限就**不发出这次请求**，而不是先花完再提醒。
 *
 * **为什么要有这一份（2026-11-23，主人："成本、成本什么的没有拦住"）**：
 * `cost-today.ts` 只是**读数**——它把当天花了多少算出来给面板看，
 * `onBatchEnd` 里也只有一句"超软阈值就提醒"。
 * 11-06 那天 3211 次调用 / 517.5M 输入 token / 89 次 402，
 * 中间没有任何一处代码拒绝过请求。提醒不是闸门。
 *
 * 判据三条，都在**发请求之前**算：
 *   ① 当日已花 token ≥ 日预算 → 拒绝（原因写清楚，面板与日志都读得到）
 *   ② 单次请求的输入估算 ≥ 单次上限 → 拒绝（这一条挡的是"一次性 70 万 token"）
 *   ③ 连续 402 达 N 次 → 拒绝（欠费不会自己好，继续试只是空转）
 *
 * 拒绝不是抛错：返回 `{ allow: false, reason, detail }`，调用方用一句话回给上层，
 * 让"没钱了/到量了"变成她与主人都看得懂的状态，而不是一串 500。
 */
import fs from 'node:fs'
import path from 'node:path'

export interface BudgetCaps {
  /** 当日 token 上限（输入+输出）。0/缺省 = 不限。 */
  dailyTokens?: number
  /** 单次请求输入 token 上限。0/缺省 = 不限。 */
  perRequestTokens?: number
  /** 连续失败多少次后停止发请求（只数 402/429/412 这类"上游把门关了"的）。0/缺省 = 不限。 */
  stopAfterFailures?: number
}

export interface BudgetDecision {
  allow: boolean
  /** 拒绝/放行的短原因（中文，直接能显示） */
  reason: string
  /** 读数：当日已用、日上限、这次要发的输入量 */
  usedToday: number
  dailyCap: number
  requestTokens: number
  perRequestCap: number
  /** 连续失败次数（读出来的） */
  consecutiveFailures: number
}

export const DEFAULT_CAPS: Required<BudgetCaps> = {
  // 默认值给保守一点：一天 300 万 token 对"个人陪伴"已经很多了，
  // 11-06 那天是一个数量级之外的事故，不是正常用量。
  dailyTokens: 3_000_000,
  // 单次 40 万：mimo 窗口 1M，但我们不该把整本历史一次塞进去。
  perRequestTokens: 400_000,
  // 连续 3 次上游把门关了就不再试（她有退避，这个只是最后一道）。
  stopAfterFailures: 3,
}

/** 只数这几类：它们是"上游拒绝服务"，与自己写错请求不同。 */
const GATE_FAILURES = new Set([402, 429, 412, 401, 403])

/**
 * 从 usage.jsonl 读**今天**的用量与最近连续失败数。
 *
 * 只读尾部窗口（同 cost-today 的理由：日志只增不减，整份扫会越来越慢）。
 * `provider` 传了就只数这个端点——换端点后不该被上一个端点的欠费吓住。
 */
export function readSpend(opts: { dataDir: string; now?: number; provider?: string; basis?: 'utc' | 'local' }): {
  usedToday: number
  consecutiveFailures: number
  calls: number
  file: string
  exists: boolean
} {
  const file = path.join(opts.dataDir, 'usage.jsonl')
  const now = opts.now ?? Date.now()
  const basis = opts.basis ?? 'local'
  const dayOf = (iso: string): string => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return basis === 'utc'
      ? iso.slice(0, 10)
      : new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
  }
  const today = dayOf(new Date(now).toISOString())
  if (!fs.existsSync(file)) return { usedToday: 0, consecutiveFailures: 0, calls: 0, file, exists: false }

  const TAIL = 2 * 1024 * 1024
  const size = fs.statSync(file).size
  const start = Math.max(0, size - TAIL)
  let raw = ''
  if (start === 0) raw = fs.readFileSync(file, 'utf8')
  else {
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      const text = buf.toString('utf8')
      const nl = text.indexOf('\n')
      raw = text.slice(nl >= 0 ? nl + 1 : 0)
    } finally { fs.closeSync(fd) }
  }

  const records: Array<{ at: number; input: number; output: number; status: number; provider: string }> = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let rec: any
    try { rec = JSON.parse(line) } catch { continue }
    const a = rec?.attempt
    const started = String(a?.startedAt ?? rec?.ts ?? '')
    if (!started) continue
    const at = new Date(started).getTime()
    if (!Number.isFinite(at)) continue
    const provider = String(a?.origin?.instance ?? '')
    if (opts.provider && provider && provider !== opts.provider) continue
    const m = a?.meters ?? {}
    records.push({
      at,
      input: Number(m.input ?? rec?.promptTokens ?? 0) || 0,
      output: Number(m.output ?? rec?.completionTokens ?? 0) || 0,
      status: Number(a?.status ?? 0) || 0,
      provider,
    })
  }
  records.sort((x, y) => x.at - y.at)

  let usedToday = 0
  let calls = 0
  for (const r of records) {
    if (dayOf(new Date(r.at).toISOString()) !== today) continue
    usedToday += r.input + r.output
    calls++
  }
  // 连续失败：只看尾部连续段（成功一次就清零），跨天也算——欠费不会因为零点就好了。
  let consecutiveFailures = 0
  for (let i = records.length - 1; i >= 0; i--) {
    const s = records[i].status
    if (GATE_FAILURES.has(s)) { consecutiveFailures++; continue }
    if (s >= 200 && s < 300) break
    // 其它状态（比如 0 = 没拿到响应）不打断连续段，但也不计入
  }
  return { usedToday, consecutiveFailures, calls, file, exists: true }
}

/**
 * 发请求前的裁决。**这是唯一的放行点**：返回 allow=false 时调用方不许再发。
 *
 * `requestTokens` 用估算（CJK 0.6 / 其它 0.3，与宿主 estimateMessagesTokens 同量级）；
 * 估大了会早一点拦，估小了会晚一点——两个方向都比"不拦"强。
 */
export function decideSpend(input: {
  dataDir: string
  requestTokens: number
  caps?: BudgetCaps
  now?: number
  provider?: string
}): BudgetDecision {
  const caps = { ...DEFAULT_CAPS, ...(input.caps ?? {}) }
  const spend = readSpend({ dataDir: input.dataDir, now: input.now, provider: input.provider })
  const base = {
    usedToday: spend.usedToday,
    dailyCap: caps.dailyTokens,
    requestTokens: input.requestTokens,
    perRequestCap: caps.perRequestTokens,
    consecutiveFailures: spend.consecutiveFailures,
  }

  if (caps.stopAfterFailures > 0 && spend.consecutiveFailures >= caps.stopAfterFailures) {
    return {
      allow: false,
      reason: `上游连续 ${spend.consecutiveFailures} 次拒绝（402/429 这类），先不发了——欠费不会自己好`,
      ...base,
    }
  }
  if (caps.perRequestTokens > 0 && input.requestTokens > caps.perRequestTokens) {
    return {
      allow: false,
      reason: `这次要发 ${input.requestTokens.toLocaleString()} tok，超过单次上限 ${caps.perRequestTokens.toLocaleString()}`,
      ...base,
    }
  }
  if (caps.dailyTokens > 0 && spend.usedToday >= caps.dailyTokens) {
    return {
      allow: false,
      reason: `今天已用 ${spend.usedToday.toLocaleString()} tok，到日预算 ${caps.dailyTokens.toLocaleString()} 了`,
      ...base,
    }
  }
  // 快到顶也给一句（allow 仍为 true）：让调用方有机会在日志里留痕，而不是默默撞线。
  if (caps.dailyTokens > 0 && spend.usedToday + input.requestTokens > caps.dailyTokens) {
    return {
      allow: true,
      reason: `这次发完会超过日预算（已用 ${spend.usedToday.toLocaleString()} + 本次 ${input.requestTokens.toLocaleString()} > ${caps.dailyTokens.toLocaleString()}）`,
      ...base,
    }
  }
  return { allow: true, reason: '在预算内', ...base }
}
