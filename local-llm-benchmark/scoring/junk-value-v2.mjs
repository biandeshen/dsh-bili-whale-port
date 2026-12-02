/**
 * 洋垃圾方案性价比再算（修正版）
 *
 * 修正两处：
 *   ① EPYC 7002/7003 是 Zen2/Zen3，只有 AVX2，没有 AVX512
 *      之前按 AVX512 估的预填充速度偏高，这里改回
 *   ② V4.1 Flash Q4 只需 276GB，384GB 就够，不必上 512GB
 *
 * 解码模型：按 KTransformers 实测锚点（671B R1，14 tok/s，215 GB/s 平台）等比缩放
 * 预填充：按指令集能力分档（AMX > AVX512 > AVX2）
 */

const GiB = 1024 ** 3
const ANCHOR = { bw: 215, tps: 14, readGB: 18.5 }
const ACHIEVED = ANCHOR.tps * ANCHOR.readGB   // 259 GB/s 等效

// ── 平台（修正指令集）──
const P = {
  e5v3_ddr3: { n: 'E5-2698B v3 ×2 + DDR3-1866', ch: 8, perCh: 14.93, eff: 0.65, cpu: 270, mb: 600, isa: 'AVX2', threads: 32 },
  e5v3_ddr4: { n: 'E5-2698B v3 ×2 + DDR4-2133', ch: 8, perCh: 17.06, eff: 0.65, cpu: 270, mb: 800, isa: 'AVX2', threads: 32 },
  epyc7001:  { n: 'EPYC 7001 单路 8ch DDR4-2666', ch: 8, perCh: 21.33, eff: 0.68, cpu: 900, mb: 1400, isa: 'AVX2', threads: 32 },
  epyc7002:  { n: 'EPYC 7002 单路 8ch DDR4-3200', ch: 8, perCh: 25.6,  eff: 0.72, cpu: 2200, mb: 1500, isa: 'AVX2', threads: 32 },
  epyc7003:  { n: 'EPYC 7003 单路 8ch DDR4-3200', ch: 8, perCh: 25.6,  eff: 0.75, cpu: 3500, mb: 1800, isa: 'AVX2', threads: 32 },
  epyc9004:  { n: 'EPYC 9004 单路 12ch DDR5-4800', ch: 12, perCh: 38.4, eff: 0.75, cpu: 9000, mb: 6000, isa: 'AVX512', threads: 64 },
  spr:       { n: 'Xeon SPR ×2 16ch DDR5-4800', ch: 16, perCh: 38.4, eff: 0.70, cpu: 24000, mb: 9000, isa: 'AMX', threads: 64 },
}
for (const p of Object.values(P)) p.bw = p.ch * p.perCh * p.eff

// ── 内存价格（二手 DDR4 ECC RDIMM 32GB，2026 中国行情，波动大）──
// 单价约 ¥6-9/GB；另加 DDR3 更便宜
const RAM_PRICE = (gb, gen = 'ddr4') => {
  const perGB = gen === 'ddr3' ? 5 : 7      // ¥/GB 中位
  return Math.round(gb * perGB / 100) * 100
}

// ── 模型（Q4）──
const MODELS = [
  { n: 'Qwen3.5-35B-A3B', ramNeed: 22, readGB: 2.2 },
  { n: 'Qwen3.5-122B-A10B', ramNeed: 68, readGB: 5.5 },
  { n: 'DeepSeek V4.1 Flash Q4', ramNeed: 276, readGB: 8 },
]

// ── 解码 ──
// 两种路径：
//   A. 模型全进显存 → GPU 带宽 × 实测达成率（3090 实测 7B Q4 = 158 tok/s，eff≈0.55）
//   B. 放不进显存 → CPU 路径，按 KTransformers 锚点缩放
const GPU_EFF = 0.55
const decode = (plat, m, gpuVram = 0) => {
  if (gpuVram >= m.ramNeed) {
    // 全在显存。MoE 的专家路由是散射读，带宽利用率低于稠密，乘 0.5
    const gpuBw = gpuVram >= 24 ? 936 : gpuVram >= 16 ? 900 : 346
    const moePenalty = m.readGB < m.ramNeed * 0.5 ? 0.5 : 1
    return (gpuBw * GPU_EFF * moePenalty) / m.readGB
  }
  const bw = ACHIEVED * (plat.bw / ANCHOR.bw)
  return Math.min(bw / m.readGB, m.readGB < 3 ? 45 : 200)
}
// ── 预填充 tok/s ──
const prefill = (plat) => ({ AMX: 280, AVX512: 175, AVX2: 85 }[plat.isa])

// ── 方案 ──
const MISC = 900        // 电源+机箱+散热（单卡）
const MISC_DUAL = 1300  // 双卡

const BUILDS = [
  { id: 'A1', p: 'e5v3_ddr3', ram: 384, gpu: null,      label: '最省钱能跑 V4.1F' },
  { id: 'A2', p: 'e5v3_ddr4', ram: 384, gpu: 'v100x1',  label: 'E5 + 单 V100' },
  { id: 'B1', p: 'epyc7001',  ram: 384, gpu: null,      label: 'EPYC 1 代纯 CPU' },
  { id: 'B2', p: 'epyc7001',  ram: 384, gpu: 'v100x1',  label: '★ EPYC 1 代 + 单 V100' },
  { id: 'B3', p: 'epyc7002',  ram: 384, gpu: 'v100x1',  label: 'EPYC 2 代 + 单 V100' },
  { id: 'B4', p: 'epyc7002',  ram: 384, gpu: 'p40x1',   label: 'EPYC 2 代 + P40 24G' },
  { id: 'C1', p: 'epyc7002',  ram: 128, gpu: null,      label: '★ 小内存：只跑 122B' },
  { id: 'C2', p: 'epyc7002',  ram: 128, gpu: 'v100x1',  label: '小内存 + 单 V100' },
  { id: 'C3', p: 'epyc7002',  ram: 64,  gpu: 'r3090x1', label: '单 3090 跑 35B' },
  { id: 'D1', p: 'epyc9004',  ram: 384, gpu: 'r3090x1', label: 'Zen4 AVX512' },
]
const GPU = {
  null:     { n: '无',          price: 0,     vram: 0,  power: 0 },
  v100x1:   { n: '1× V100 16G', price: 1150,  vram: 16, power: 250, risk: 'sm_70' },
  p40x1:    { n: '1× P40 24G',  price: 1600,  vram: 24, power: 250, risk: '带宽低' },
  r3090x1:  { n: '1× 3090 24G', price: 5500,  vram: 24, power: 350, risk: '无' },
}

console.log('═'.repeat(104))
console.log('  一、平台带宽（修正版：只有 Zen4 与 SPR 有 AVX512）')
console.log('═'.repeat(104))
console.log('  平台'.padEnd(38) + '带宽'.padStart(9) + '指令集'.padStart(9) + '预填充'.padStart(9) + '  CPU+板')
console.log('  ' + '-'.repeat(100))
for (const p of Object.values(P)) {
  console.log('  ' + p.n.padEnd(38) + (p.bw.toFixed(0) + 'G').padStart(9) + p.isa.padStart(9) +
    (prefill(p) + ' t/s').padStart(9) + ('¥' + (p.cpu + p.mb)).padStart(10))
}

console.log('\n' + '═'.repeat(104))
console.log('  二、模型的内存需求（Q4，这才是分档依据）')
console.log('═'.repeat(104))
console.log('  模型'.padEnd(26) + '权重'.padStart(9) + 'KV余量'.padStart(9) + '实际需要'.padStart(10) + '  最小内存档')
console.log('  ' + '-'.repeat(96))
for (const m of MODELS) {
  const kv = m.ramNeed > 200 ? 12 : m.ramNeed > 50 ? 8 : 6
  const need = m.ramNeed + kv
  const tier = need <= 96 ? '96G' : need <= 128 ? '128G' : need <= 192 ? '192G' : need <= 256 ? '256G' : need <= 384 ? '384G' : '512G'
  console.log('  ' + m.n.padEnd(26) + (m.ramNeed + 'G').padStart(9) + ('+' + kv + 'G').padStart(9) +
    (need + 'G').padStart(10) + '  ' + tier)
}

console.log('\n' + '═'.repeat(104))
console.log('  三、方案总表：成本 / 能跑什么 / 多快')
console.log('═'.repeat(104))
console.log('  编号'.padEnd(5) + '方案'.padEnd(26) + '显卡'.padEnd(14) + '内存'.padStart(7) + '总价'.padStart(9) +
  '122B'.padStart(8) + 'V4.1F'.padStart(9) + '35B'.padStart(7) + '预填64K'.padStart(9) + '  月电')
console.log('  ' + '-'.repeat(100))

const rows = []
for (const b of BUILDS) {
  const plat = P[b.p]
  const gpu = GPU[b.gpu]
  const ramGen = b.p === 'e5v3_ddr3' ? 'ddr3' : 'ddr4'
  const ram = RAM_PRICE(b.ram, ramGen)
  const misc = gpu.vram > 0 ? MISC : MISC
  const total = plat.cpu + plat.mb + ram + gpu.price + misc
  const power = (plat.ch * 12) + gpu.power + 100   // 粗估
  const m122 = MODELS[1], v41 = MODELS[2]
  const d122 = b.ram >= m122.ramNeed + 8 ? decode(plat, m122, gpu.vram) : null
  const dV41 = b.ram >= v41.ramNeed + 12 ? decode(plat, v41, gpu.vram) : null
  // 预填充：V4.1F 这类大模型必然走 CPU；小模型若全进显存则走 GPU
  const bigModelNeedsCpu = true   // 表里的 122B/V4.1F 都超出任何单卡，走 CPU
  const pf = bigModelNeedsCpu ? prefill(plat) : 2000
  const elec = (power / 1000) * 8 * 30 * 0.6
  rows.push({ ...b, plat, gpu, total, d122, dV41, pf, elec, ram })
  const m35 = MODELS[0]
  const d35 = b.ram >= m35.ramNeed + 6 ? decode(plat, m35, gpu.vram) : null
  console.log('  ' + b.id.padEnd(5) + b.label.padEnd(26) + gpu.n.padEnd(14) + (b.ram + 'G').padStart(7) +
    ('¥' + total.toLocaleString()).padStart(9) +
    (d122 ? d122.toFixed(0) : '—').padStart(8) +
    (dV41 ? dV41.toFixed(0) : '—').padStart(9) +
    (d35 ? d35.toFixed(0) : '—').padStart(7) +
    ((65536 / pf / 60).toFixed(1) + '分').padStart(9) + ('¥' + elec.toFixed(0)).padStart(7))
}

console.log('\n' + '═'.repeat(104))
console.log('  四、每千元买到多少解码速度（V4.1 Flash，只算装得下的）')
console.log('═'.repeat(104))
const viable = rows.filter((r) => r.dV41).sort((a, b) => (b.dV41 / b.total) - (a.dV41 / a.total))
console.log('  编号  方案'.padEnd(38) + '总价'.padStart(9) + 'tok/s'.padStart(9) + '  tok/s 每千元')
console.log('  ' + '-'.repeat(92))
for (const r of viable) {
  console.log('  ' + r.id.padEnd(5) + r.label.padEnd(38) + ('¥' + r.total.toLocaleString()).padStart(9) +
    r.dV41.toFixed(0).padStart(9) + ((r.dV41 / (r.total / 1000)).toFixed(3)).padStart(14))
}

console.log('\n' + '═'.repeat(104))
console.log('  五、和云 API 比：多久能回本')
console.log('═'.repeat(104))
// DeepSeek V4.1 Flash API 约 $0.15/M 输入、$0.30/M 输出 → 按 20:1 输入输出比，
// 每个输出 token 摊 20 输入 token：(0.30 + 20*0.15/20) = 0.45 USD/M ≈ ¥3.2/M 输出
const API_CNY_PER_M = 3.2
console.log(`  V4.1 Flash API 约 ¥${API_CNY_PER_M}/百万输出 token（含输入摊薄，估算）\n`)
console.log('  月用量'.padEnd(16) + 'API 月费'.padStart(12) + '  ¥8,800 硬件回本周期')
console.log('  ' + '-'.repeat(72))
for (const mTok of [1, 5, 20, 100, 500]) {
  const apiCost = mTok * API_CNY_PER_M
  const months = 8800 / apiCost
  const human = months > 120 ? `${(months / 12).toFixed(0)} 年` : `${months.toFixed(0)} 个月`
  console.log(`  ${String(mTok).padStart(3)}M token/月`.padEnd(16) + ('¥' + apiCost.toFixed(0)).padStart(12) + '  ' + human)
}
console.log(`
  ⚠ 结论：月用量 < 100M token 时，API 永远比硬件便宜。
     硬件只有在"隐私/离线/合规"或"月用量 > 500M"时才划算。
`)

console.log('═'.repeat(104))
console.log('  六、推荐（按"最省钱能跑目标模型"排）')
console.log('═'.repeat(104))
const best = viable[0]
console.log(`
  ┌─ 想跑 122B-A10B（68GB）─────────────────────────────────────┐
  │ 最省：EPYC 7002 + 128GB（纯 CPU）¥${(P.epyc7002.cpu + P.epyc7002.mb + RAM_PRICE(128) + MISC).toLocaleString()}
  │   约 32 tok/s，比 2×3090（¥11,000，140 tok/s）便宜一半多
  │ 要更快才上 3090
  └──────────────────────────────────────────────────────────────┘

  ┌─ 想跑 V4.1 Flash（276GB）───────────────────────────────────┐
  │ 最省：EPYC 7001 + 384GB（无 GPU）¥${(P.epyc7001.cpu + P.epyc7001.mb + RAM_PRICE(384) + MISC).toLocaleString()}
  │ 甜点：${best.id} ${best.label} ¥${best.total.toLocaleString()} → 约 ${best.dV41.toFixed(0)} tok/s
  │ 注意：64K 预填充 ${(65536 / best.pf / 60).toFixed(1)} 分钟，只能批处理
  └──────────────────────────────────────────────────────────────┘

  ┌─ 别忘了这些────────────────────────────────────────────────┐
  │ · 整机二手（Dell R740 / HP DL380 Gen10）常比自拼便宜
  │   带 256-384G 内存的整机约 ¥5,000-8,000
  │ · 内存占预算 30-40%，是最大变量，涨价就吃光余量
  │ · V100/P40 都有技术债（sm_70 / 带宽低），3090 才零风险
  └──────────────────────────────────────────────────────────────┘
`)
