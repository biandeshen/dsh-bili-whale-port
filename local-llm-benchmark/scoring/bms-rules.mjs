/**
 * BMS v1 的评分规则：门禁 / 维度 / 场景权重。
 * 与 bms-core.mjs 分开，因为规则会随证据增长而改，引擎不该跟着改。
 */
import { EVIDENCE, interp, interpLog2, CURVE_CONTEXT, CURVE_ACCURACY, CURVE_PREFILL_SEC,
  CURVE_DECODE_TPS, CURVE_VRAM_EFF, CURVE_COST_PER_MTOK, CURVE_CTX_EFF, CURVE_TOKENS_PER_TASK, paramBand, quantFactor } from './bms-core.mjs'

// ── 硬门禁：不通过则不入榜 ──
export const GATES = [
  { id: 'G1', name: '可加载', test: (m) => m.loadStatus === 'OK', fail: '无法加载或运行' },
  {
    id: 'G2', name: '上下文≥32K(实测)',
    test: (m) => (m.measured?.contextVerifiedTier ?? 0) >= 32768,
    fail: '实测可用上下文 < 32K，无法承载仓库级任务',
  },
  {
    id: 'G3', name: '60K预填充≤300s',
    test: (m) => {
      const s = m.measured?.prefillSecAt60K
      return s !== null && s !== undefined && Number.isFinite(s) && s <= 300
    },
    fail: '60K 预填充 > 300s（硬上限；180s 是常规线）',
  },
  {
    id: 'G4', name: '工具调用可解析',
    test: (m) => m.measured?.toolCallParse !== false,
    fail: '工具调用参数无法解析',
  },
]

// ── 维度 ──
export const DIMENSIONS = {
  C1: {
    code: 'C1', name: '上下文深度', axis: 'capability',
    raw: (m) => m.measured?.contextVerifiedTier,
    curve: (x) => interpLog2(x, CURVE_CONTEXT),
    evidence: (m) => m.evidence?.context ?? 'F',
    howto: '实测通过的最高档；训练上限不算，num_ctx 设置值不算',
  },
  C2: {
    code: 'C2', name: '上下文保真度', axis: 'capability',
    raw: (m) => { const a = m.measured?.longCtx; return a && a.total ? a.passed / a.total : null },
    curve: (x) => interp(x, CURVE_ACCURACY),
    coverage: (m) => { const t = m.measured?.longCtx?.total ?? 0; return t >= 16 ? 1.0 : t >= 8 ? 0.85 : t >= 4 ? 0.6 : 0 },
    evidence: (m) => ((m.measured?.longCtx?.total ?? 0) >= 4 ? (m.evidence?.longCtx ?? 'F') : 'F'),
    howto: '准确率 × 覆盖系数；<4 题记 0',
  },
  C3: {
    code: 'C3', name: '结构化输出', axis: 'capability',
    raw: (m) => (m.measured?.structuredOutput === true ? 100 : null),
    curve: (x) => x,
    evidence: (m) => (m.measured?.structuredOutput === true ? (m.evidence?.structuredOutput ?? 'F') : 'F'),
    howto: '严格 JSON schema 一次输出；失败或未测 = 0',
  },
  C4: {
    code: 'C4', name: '工具/Agent闭环', axis: 'capability',
    // 2026-11-25 修正：旧版只看"任务通过率"，三模型都 7/7 → 满分、零区分度，
    // 并且把 MiMo「76 次调用 51 次被拒」这类工具参数格式缺陷完全漏掉
    // （任务书 §七 明确要求"实际工具调用成功率"与"不必要工具调用率"两个独立指标）。
    // 现在取「任务通过率」与「工具调用成功率」的几何均值：
    // 任务过了但工具全是试错撞对的，不该拿满分。
    raw: (m) => {
      const a = m.measured?.agent
      if (!a || !a.total) return null
      const passRate = a.passed / a.total
      const callRate = typeof a.toolCallSuccessRate === 'number' ? a.toolCallSuccessRate / 100 : null
      return callRate === null ? passRate : Math.sqrt(passRate * callRate)
    },
    curve: (x) => interp(x, CURVE_ACCURACY),
    coverage: (m) => { const t = m.measured?.agent?.total ?? 0; return t >= 6 ? 1.0 : t >= 3 ? 0.7 : 0 },
    evidence: (m) => ((m.measured?.agent?.total ?? 0) >= 3 ? (m.evidence?.agent ?? 'F') : 'F'),
    howto: '√(任务通过率 × 工具调用成功率)；不必要调用另记。<3 任务 = 证据不足',
  },
  C5: {
    code: 'C5', name: '真实工程任务', axis: 'capability',
    raw: (m) => { const a = m.measured?.engineering; return a && a.total ? a.passed / a.total : null },
    curve: (x) => interp(x, CURVE_ACCURACY),
    coverage: (m) => ((m.measured?.engineering?.total ?? 0) >= 3 ? 1.0 : 0),
    evidence: (m) => ((m.measured?.engineering?.total ?? 0) >= 3 ? (m.evidence?.engineering ?? 'F') : 'F'),
    howto: '多模块 Maven / Vue 构建 / 跨10+文件重构；**当前全空 = 0**',
  },
  C6: {
    code: 'C6', name: '多模态', axis: 'capability',
    raw: (m) => (m.measured?.multimodalVerified === true ? 100 : null),
    curve: (x) => x,
    evidence: (m) => (m.measured?.multimodalVerified === true ? (m.evidence?.multimodal ?? 'F') : 'F'),
    howto: '**带 mmproj ≠ 可用**；未实测看图/看视频 = 0',
  },
  C7: {
    code: 'C7', name: '中文能力', axis: 'capability',
    raw: (m) => { const a = m.measured?.chinese; return a && a.total ? a.passed / a.total : null },
    curve: (x) => interp(x, CURVE_ACCURACY),
    coverage: (m) => { const t = m.measured?.chinese?.total ?? 0; return t >= 5 ? 1.0 : t >= 2 ? 0.5 : 0 },
    evidence: (m) => ((m.measured?.chinese?.total ?? 0) >= 2 ? (m.evidence?.chinese ?? 'F') : 'F'),
    howto: '中文理解/表达；<2 题 = 证据不足',
  },
  C8: {
    code: 'C8', name: '长时稳定性', axis: 'capability',
    raw: (m) => (m.measured?.longRun?.verified === true ? m.measured.longRun.score : null),
    curve: (x) => x,
    evidence: (m) => (m.measured?.longRun?.verified === true ? (m.evidence?.longRun ?? 'F') : 'F'),
    howto: '24h 连续不崩不退化；**当前全空 —— 最大缺口**',
  },
  E1: {
    code: 'E1', name: '预填充效率', axis: 'efficiency',
    raw: (m) => m.measured?.prefillSecAt60K,
    curve: (x) => interp(x, CURVE_PREFILL_SEC),
    evidence: (m) => m.evidence?.prefill ?? 'F',
    howto: '60K 输入耗时；180s = 60 分（门槛即及格线）',
  },
  E2: {
    code: 'E2', name: '解码速度', axis: 'efficiency',
    raw: (m) => m.measured?.decodeTps,
    curve: (x) => interp(x, CURVE_DECODE_TPS),
    evidence: (m) => m.evidence?.decode ?? 'F',
    howto: '主力上下文档的实测 tok/s',
  },
  E3: {
    code: 'E3', name: '上下文性价比', axis: 'efficiency',
    raw: (m) => {
      const v = m.measured?.vramGiB
      const c = m.measured?.contextVerifiedTier
      if (!v || !c) return null
      return (c / 1024) / v
    },
    curve: (x) => interpLog2(x, CURVE_VRAM_EFF),
    evidence: (m) => (m.measured?.vramGiB ? 'B' : 'F'),
    howto: '每 GiB 显存换多少 K 上下文；滑动窗口架构占优',
  },
  E4: {
    code: 'E4', name: '单位成本产能', axis: 'efficiency',
    raw: (m) => m.measured?.costPerMtok,
    curve: (x) => interpLog2(x, CURVE_COST_PER_MTOK),
    evidence: (m) => (m.measured?.costPerMtok ? 'B' : 'F'),
    howto: '¥/百万有效token（含达成率）；需硬件价与利用率假设',
  },
  E5: {
    code: 'E5', name: '工具增强效率', axis: 'efficiency',
    // 不是"有没有配 code graph"，而是"同样任务要多少 token"。
    // 实测：本仓 151 万 token 源码 → 1.9 万 token 图谱，压缩 79:1
    raw: (m) => m.measured?.tokensPerTask,
    curve: (x) => interpLog2(x, CURVE_TOKENS_PER_TASK),
    coverage: (m) => (m.measured?.tokensPerTask ? 1 : 0),
    evidence: (m) => (m.measured?.tokensPerTask ? 'B' : 'F'),
    howto: '完成一个真实任务平均消耗多少输入 token。**当前全空**——需实测"带/不带图谱"两种配置',
  },
}

// ── 场景权重 ──
export const PROFILES = {
  general: {
    label: '综合通用',
    cap: { C1: 8, C2: 10, C3: 8, C4: 18, C5: 20, C6: 6, C7: 8, C8: 20 },
    eff: { E1: 30, E2: 20, E3: 18, E4: 17, E5: 15 },
  },
  coding: {
    label: '编码员工',
    cap: { C1: 18, C2: 12, C3: 10, C4: 22, C5: 25, C6: 0, C7: 3, C8: 8 },
    eff: { E1: 34, E2: 17, E3: 17, E4: 17, E5: 15 },
  },
  longctx: {
    label: '长文档/仓库分析',
    cap: { C1: 30, C2: 28, C3: 5, C4: 15, C5: 10, C6: 5, C7: 5, C8: 0 },
    eff: { E1: 42, E2: 8, E3: 21, E4: 13, E5: 16 },
  },
  companion: {
    label: '陪伴/角色扮演',
    cap: { C1: 10, C2: 8, C3: 5, C4: 10, C5: 0, C6: 5, C7: 30, C8: 30 },
    eff: { E1: 17, E2: 38, E3: 17, E4: 13, E5: 15 },
  },
  budget: {
    label: '成本优先',
    cap: { C1: 10, C2: 8, C3: 5, C4: 15, C5: 12, C6: 0, C7: 5, C8: 0 },
    eff: { E1: 16, E2: 16, E3: 8, E4: 42, E5: 18 },
  },
  // 上下文优先：把"能读完"当第一能力，而不是"够用就行"
  ctxfirst: {
    label: '上下文优先',
    cap: { C1: 34, C2: 24, C3: 4, C4: 12, C5: 8, C6: 2, C7: 4, C8: 0 },
    eff: { E1: 28, E2: 12, E3: 28, E4: 12, E5: 20 },
  },
  // 上下文+质量并重：既要读得完，也要做对
  ctxquality: {
    label: '上下文+质量并重',
    cap: { C1: 26, C2: 18, C3: 6, C4: 16, C5: 16, C6: 3, C7: 5, C8: 4 },
    eff: { E1: 25, E2: 17, E3: 25, E4: 17, E5: 16 },
  },
}

// ── 计算 ──
export function checkGates(m) {
  const results = GATES.map((g) => ({ id: g.id, name: g.name, pass: !!g.test(m), fail: g.fail }))
  return { all: results.every((r) => r.pass), results }
}

export function scoreModel(m, profileKey = 'general') {
  const profile = PROFILES[profileKey]
  const gates = checkGates(m)
  const band = paramBand(m.paramsB ?? 7)
  const qf = quantFactor(m.quant)

  const dimResults = {}
  let capWeighted = 0, capWeightTotal = 0
  let effWeighted = 0, effWeightTotal = 0

  for (const [code, dim] of Object.entries(DIMENSIONS)) {
    const isCap = dim.axis === 'capability'
    const w = isCap ? profile.cap[code] : profile.eff[code]
    if (!w) { dimResults[code] = { skipped: true, name: dim.name, axis: dim.axis }; continue }

    const rawVal = dim.raw(m)
    const curveVal = rawVal === null || rawVal === undefined ? null : dim.curve(rawVal)
    const cov = dim.coverage ? dim.coverage(m) : 1
    const ev = dim.evidence(m)
    const evFactor = EVIDENCE[ev]?.factor ?? 0

    const scored = curveVal === null ? 0 : curveVal * cov * evFactor

    dimResults[code] = {
      name: dim.name, axis: dim.axis, weight: w,
      raw: rawVal === null || rawVal === undefined ? null : (typeof rawVal === 'number' ? Math.round(rawVal * 1000) / 1000 : rawVal),
      curve: curveVal === null ? null : Math.round(curveVal * 10) / 10,
      coverage: cov, evidence: ev, evidenceFactor: evFactor,
      score: Math.round(scored * 10) / 10,
      howto: dim.howto,
    }

    if (isCap) { capWeighted += scored * w; capWeightTotal += w }
    else { effWeighted += scored * w; effWeightTotal += w }
  }

  const capRaw = capWeightTotal ? capWeighted / capWeightTotal : 0
  const capWithBonus = Math.min(band.ceiling, capRaw * (1 + band.bonus))
  const effNorm = effWeightTotal ? effWeighted / effWeightTotal : 0
  const final = gates.all ? (capWithBonus * 0.5 + effNorm * 0.5) : 0

  let coveredW = 0, totalW = 0
  for (const r of Object.values(dimResults)) {
    if (r.skipped) continue
    totalW += r.weight
    if (r.evidence !== 'F') coveredW += r.weight
  }

  return {
    model: m.name, profile: profileKey, profileLabel: profile.label,
    paramsB: m.paramsB, band: band.label, quant: m.quant, quantFactor: qf,
    gates, eligible: gates.all, dimensions: dimResults,
    capabilityRaw: Math.round(capRaw * 10) / 10,
    capabilityWithBonus: Math.round(capWithBonus * 10) / 10,
    bandBonus: band.bonus, ceiling: band.ceiling,
    efficiency: Math.round(effNorm * 10) / 10,
    final: Math.round(final * 10) / 10,
    evidenceCoverage: totalW ? Math.round((coveredW / totalW) * 100) / 100 : 0,
    source: m.source ?? null,
  }
}
