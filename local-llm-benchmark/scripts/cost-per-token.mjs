/**
 * 每单位成本每月有效产能估算。
 *
 * 模型：生成速度 ≈ 有效带宽 / 每 token 读取字节数
 *   有效带宽 = 峰值带宽 × 解码利用率
 *   利用率由本机实测标定（2080Ti / TB3），其他平台是**假设**，明确标注
 *
 * "有效产出" 不只是 token 数：
 *   有效 token = 裸 token × 任务达成率 × (1 - 返工率)
 *   本机实测只能给出 9B 级模型的达成率；大模型是未知，用区间而不是单点
 *
 *   node local-llm-benchmark/scripts/cost-per-token.mjs
 */
const H = 3600

// ── 1. 实测标定（本机真实测量） ──
const MEASURED = [
  { model: 'Qwen3.5-9B Q4KM', bytes: 5.627, ctx: '32K', tps: 63.1 },
  { model: 'Qwen3.5-9B Q4KM', bytes: 5.627, ctx: '64K', tps: 40.7 },
  { model: 'Qwen3.5-9B Q4KM', bytes: 5.627, ctx: '128K', tps: 40.0 },
  { model: 'Gemma4-12B QAT', bytes: 6.976, ctx: '32K', tps: 50.3 },
  { model: 'Gemma4-12B QAT', bytes: 6.976, ctx: '64K', tps: 34.2 },
]
const BW_2080TI = 616

console.log('=== 1. 实测标定：解码利用率（本机真实测量）===')
const effs = []
for (const m of MEASURED) {
  const eff = (m.tps * m.bytes) / BW_2080TI
  effs.push(eff)
  console.log(`  ${m.model.padEnd(16)} ${m.ctx.padStart(4)}  ${String(m.tps).padStart(5)} tok/s → 利用率 ${(eff * 100).toFixed(1)}%`)
}
const eff32 = (63.1 * 5.627 + 50.3 * 6.976) / 2 / BW_2080TI
const eff64 = (40.7 * 5.627 + 34.2 * 6.976) / 2 / BW_2080TI
console.log(`  → 32K 平均 ${(eff32 * 100).toFixed(1)}% · 64K 平均 ${(eff64 * 100).toFixed(1)}%`)

// ── 2. 各平台假设 ──
// 直连 PCIe 的 CUDA 卡：没有 TB3 / WDDM 损失，但受计算与调度开销拖累
// Apple：VDF 口径 60%（解码），长上下文折减
// DGX Spark：由第三方锚点反推
//   122B-A10B Q6_K 104GB → 14 tok/s：254 GiB/s ÷ 6.5 GiB 激活 = 39 tok/s@100% → eff≈36%
//   35B-A3B Q8 41GB → 32 tok/s：254 GiB/s ÷ 4 GiB = 63 tok/s@100% → eff≈50%
//   但 DGX 实测数据来源不统一，取偏保守的下限
const PLATFORM_EFF = {
  'cuda-pcie': { 32: 0.70, 64: 0.52, 128: 0.46 },
  'cuda-tb3': { 32: eff32, 64: eff64, 128: 0.372 },
  'apple': { 32: 0.60, 64: 0.48, 128: 0.42 },
  'dgx': { 32: 0.32, 64: 0.24, 128: 0.18 },
}

// MoE 额外折减：专家路由是散射读，不是顺序流式读，实际带宽利用率显著低于稠密模型。
// 真实锚点：Qwen3-30B-A3B 在 3090 上社区实测约 100–150 tok/s，而不是公式给的四五百。
// 所以对 MoE 统一乘 0.33，把公式从"理论上限"拉回"现实量级"。
const MOE_PENALTY = 0.33

// ── 3. 硬件与价格（2026-11，人民币为估算，含税/跨境溢价） ──
const HW = {
  '2080Ti 11G（已有）': { cny: 0, bw: 616, cls: 'cuda-tb3', powerW: 400 },
  '2080Ti 22G（魔改）': { cny: 4000, bw: 616, cls: 'cuda-pcie', powerW: 400 },
  'RTX 3090 24G（二手）': { cny: 5500, bw: 936, cls: 'cuda-pcie', powerW: 500 },
  'RTX 4090 24G': { cny: 11500, bw: 1008, cls: 'cuda-pcie', powerW: 550 },
  'RTX 5090 32G': { cny: 16000, bw: 1792, cls: 'cuda-pcie', powerW: 700 },
  'M5 Max 128G': { cny: 36700, bw: 614, cls: 'apple', powerW: 140 },
  'M5 Ultra 96G': { cny: 39600, bw: 1200, cls: 'apple', powerW: 300 },
  'M5 Ultra 256G': { cny: 68400, bw: 1200, cls: 'apple', powerW: 300 },
  'M5 Ultra 512G': { cny: 160600, bw: 1200, cls: 'apple', powerW: 300 },
  'DGX Spark 128G': { cny: 50000, bw: 273, cls: 'dgx', powerW: 240 },
}

// ── 4. 各机器能跑的最好模型 ──
// bytes = 每生成一个 token 需要读的权重字节数（GiB）
// 稠密模型 ≈ 全量权重；MoE 模型 ≈ 激活专家对应的权重量（再乘 MOE_PENALTY）
// achievable = 该机器上的现实速度锚点（有第三方/社区数据时填，无则 null 走公式）
const CASES = [
  { hw: '2080Ti 11G（已有）', model: 'Qwen3.5-9B Q4', bytes: 5.24, ctx: 64, achievable: 40.7, note: '本机实测' },
  { hw: '2080Ti 22G（魔改）', model: 'Qwen3.5-27B Q4', bytes: 16.7, ctx: 64, achievable: null },
  { hw: '2080Ti 22G（魔改）', model: 'Qwen3.5-35B-A3B IQ4（MoE）', bytes: 1.6, ctx: 32, moe: true, achievable: null },
  { hw: 'RTX 3090 24G（二手）', model: 'Qwen3.5-27B Q4', bytes: 16.7, ctx: 64, achievable: null },
  { hw: 'RTX 3090 24G（二手）', model: 'Qwen3.5-35B-A3B IQ4（MoE）', bytes: 1.6, ctx: 32, moe: true, achievable: 120, note: '同类 30B-A3B 社区实测 100–150' },
  { hw: 'RTX 4090 24G', model: 'Qwen3.5-27B Q4', bytes: 16.7, ctx: 64, achievable: null },
  { hw: 'RTX 5090 32G', model: 'Qwen3.5-35B-A3B Q4（MoE）', bytes: 2.2, ctx: 64, moe: true, achievable: null },
  { hw: 'M5 Max 128G', model: 'Qwen3.5-35B-A3B Q4（MoE）', bytes: 2.2, ctx: 128, moe: true, achievable: null },
  { hw: 'M5 Max 128G', model: 'Qwen3.5-70B 级 Q4', bytes: 40, ctx: 32, achievable: null },
  { hw: 'M5 Ultra 96G', model: 'Qwen3.5-35B-A3B Q8（MoE）', bytes: 4.0, ctx: 128, moe: true, achievable: null },
  { hw: 'M5 Ultra 256G', model: 'Qwen3.5-122B-A10B Q4（MoE）', bytes: 5.5, ctx: 128, moe: true, achievable: null },
  { hw: 'M5 Ultra 512G', model: '400GB 级（DeepSeek-V4 量级）', bytes: 400, ctx: 64, achievable: null, onlyOption: true },
  { hw: 'DGX Spark 128G', model: 'Qwen3.5-35B-A3B Q8（MoE）', bytes: 4.0, ctx: 65, moe: true, achievable: 32, note: '第三方 32 tok/s' },
  { hw: 'DGX Spark 128G', model: 'Qwen3.5-122B-A10B Q6（MoE）', bytes: 6.5, ctx: 8, moe: true, achievable: 14, note: '第三方 14 tok/s' },
]

// ── 5. 任务达成率（只有 9B 级是本机实测） ──
const QUALITY = {
  'Qwen3.5-9B Q4': { succ: 0.75, rework: 0.20, src: '实测 7/7 短任务；真实工程未测，取保守值' },
  'Qwen3.5-27B Q4': { succ: 0.82, rework: 0.15, src: '假设' },
  'Qwen3.5-35B-A3B IQ4（MoE）': { succ: 0.80, rework: 0.18, src: '假设' },
  'Qwen3.5-35B-A3B Q4（MoE）': { succ: 0.85, rework: 0.15, src: '假设' },
  'Qwen3.5-35B-A3B Q8（MoE）': { succ: 0.88, rework: 0.12, src: '假设' },
  'Qwen3.5-70B 级 Q4': { succ: 0.88, rework: 0.12, src: '假设' },
  'Qwen3.5-122B-A10B Q4（MoE）': { succ: 0.90, rework: 0.10, src: '假设' },
  'Qwen3.5-122B-A10B Q6（MoE）': { succ: 0.90, rework: 0.10, src: '假设' },
  '400GB 级（DeepSeek-V4 量级）': { succ: 0.94, rework: 0.07, src: '假设（接近云端强模型）' },
}

const ELEC = 0.6 // 元/kWh
const MONTH_H = 24 * 30 // 720h
// 现实利用率：不是满载。agent 负载是脉冲式，排队、思考、等人看、
// 上下文重建的空档。业界经验值 30–50%，取 40%。
const REAL_DUTY = 0.40

console.log('\n=== 2. 每台机器：裸 token 产能 ===')
console.log('机器'.padEnd(22) + '模型'.padEnd(34) + 'tok/s'.padStart(8) + '达成/返工'.padStart(10) + '有效tok/s'.padStart(10) + '  来源')
const rows = []
for (const c of CASES) {
  const hw = HW[c.hw]
  const p = PLATFORM_EFF[hw.cls]
  const ctxKey = c.ctx <= 32 ? 32 : c.ctx <= 64 ? 64 : 128
  const eff = p[ctxKey]
  let tps
  if (c.achievable != null) {
    tps = c.achievable
  } else {
    tps = (hw.bw * eff) / c.bytes
    if (c.moe) tps *= MOE_PENALTY
  }
  const q = QUALITY[c.model]
  const effectiveTps = tps * q.succ * (1 - q.rework)
  rows.push({ ...c, hwCny: hw.cny, bw: hw.bw, powerW: hw.powerW, eff, tps, q, effectiveTps })

  console.log(
    c.hw.padEnd(22) +
    c.model.padEnd(34) +
    tps.toFixed(1).padStart(8) +
    `${(q.succ * 100).toFixed(0)}%/${(q.rework * 100).toFixed(0)}%`.padStart(10) +
    effectiveTps.toFixed(1).padStart(10) +
    '  ' + (c.note || (c.moe ? '公式×0.33' : '公式'))
  )
}

console.log(`\n=== 3. 每月产能与成本（现实利用率 ${(REAL_DUTY * 100).toFixed(0)}% = ${Math.round(MONTH_H * REAL_DUTY)}h/月；电费 ${ELEC} 元/kWh）===`)
console.log('机器'.padEnd(22) + '有效tok/月'.padStart(12) + '硬件元'.padStart(8) + '电费/月'.padStart(9) + '三年摊¥/M'.padStart(11) + '  模型')
const perMtok = []
for (const r of rows) {
  const monthlyTok = r.effectiveTps * H * MONTH_H * REAL_DUTY
  const elecCny = (r.powerW / 1000) * MONTH_H * REAL_DUTY * ELEC
  const threeYearMonthly = r.hwCny / 36 + elecCny
  const threeYearPerM = monthlyTok > 0 ? threeYearMonthly / (monthlyTok / 1e6) : Infinity
  perMtok.push({ hw: r.hw, model: r.model, threeYearPerM, monthlyTok, onlyOption: r.onlyOption })
  console.log(
    r.hw.padEnd(22) +
    (monthlyTok / 1e6).toFixed(0).padStart(10) + 'M' +
    String(r.hwCny).padStart(8) +
    elecCny.toFixed(0).padStart(9) +
    ('¥' + threeYearPerM.toFixed(2)).padStart(11) +
    '  ' + r.model
  )
}

console.log('\n=== 4. 按"三年摊销后每百万有效 token 成本"排序 ===')
console.log('（只比"能跑同一档能力"的，跨能力档直接比成本没有意义）')
perMtok.sort((a, b) => a.threeYearPerM - b.threeYearPerM)
for (const p of perMtok) {
  const tag = p.onlyOption ? '  ← 唯一能跑的方案' : ''
  console.log(`  ¥${p.threeYearPerM.toFixed(2).padStart(8)} / 百万有效tok   ${p.hw.padEnd(22)} ${p.model}${tag}`)
}

console.log('\n=== 5. 与云端 API 对照（同口径：有效 token）===')
// 云端：按量计费，无硬件投入；这里只算"等效自建成本"的对照线
const CLOUD = [
  { name: '国产中端 API（估）', inPerM: 1, outPerM: 2 },
  { name: '国产旗舰 API（估）', inPerM: 4, outPerM: 16 },
  { name: '国际旗舰 API（估）', inPerM: 22, outPerM: 110 },
]
// 假设一个 agent 任务：输入:输出 = 20:1（长上下文重送），输出占计费大头
for (const c of CLOUD) {
  // 简化：按输出为主，1 个输出 token 摊 20 输入 token
  const perMOutput = c.outPerM + (20 * c.inPerM) / 20 * 1
  console.log(`  ${c.name.padEnd(22)} 约 ¥${perMOutput.toFixed(1)} / 百万输出 token（含输入摊薄）`)
}

console.log('\n注：')
console.log('  · 达成率/返工率只有 Qwen3.5-9B 有实测支撑，其余是假设，不能当结论')
console.log('  · 自建产能是"名义上限"，实际受任务排队、上下文长度波动、空闲时间影响')
console.log('  · 云端价格是估算区间，不是实时报价')
