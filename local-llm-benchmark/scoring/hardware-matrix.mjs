/**
 * 本地大模型硬件选型总表
 *
 * 统一标尺：
 *   · 解码速度 = 校准锚点 × (平台带宽 / 锚点带宽) × (锚点每token读取 / 本模型读取)
 *   · 锚点：KTransformers 实测，671B R1 Q4，双路 Sapphire Rapids + 24G GPU
 *           → 14 tok/s，平台约 215 GB/s，每 token 读 18.5 GB
 *   · 预填充按 CPU 单核性能 + AMX/AVX512 能力分档
 *
 * 所有速度都是**推算**，带误差区间。只有标注"实测"的才是真数据。
 */

const ANCHOR = { bw: 215, tps: 14, readGB: 18.5 }
const ANCHOR_ACHIEVED = ANCHOR.tps * ANCHOR.readGB   // 259 GB/s 等效

// ── 平台定义 ──
const P = {
  e5v3_ddr3: { name: 'E5-2698B v3 ×2 + DDR3-1866', ch: 8, perCh: 14.93, eff: 0.65,
    platPrice: 870, power: 450, amx: false, avx512: false, year: 2014 },
  e5v3_ddr4: { name: 'E5-2698B v3 ×2 + DDR4-2133', ch: 8, perCh: 17.06, eff: 0.65,
    platPrice: 1070, power: 450, amx: false, avx512: false, year: 2014 },
  epyc7002: { name: 'EPYC 7002 单路 8ch DDR4-3200', ch: 8, perCh: 25.6, eff: 0.72,
    platPrice: 3700, power: 300, amx: false, avx512: true, year: 2019 },
  epyc7003: { name: 'EPYC 7003 单路 8ch DDR4-3200', ch: 8, perCh: 25.6, eff: 0.75,
    platPrice: 5300, power: 320, amx: false, avx512: true, year: 2021 },
  spr: { name: 'Xeon Sapphire Rapids ×2 8ch DDR5-4800', ch: 16, perCh: 38.4, eff: 0.70,
    platPrice: 30000, power: 700, amx: true, avx512: true, year: 2023 },
  epyc9004: { name: 'EPYC 9004 单路 12ch DDR5-4800', ch: 12, perCh: 38.4, eff: 0.75,
    platPrice: 26000, power: 400, amx: false, avx512: true, year: 2022 },
}

for (const p of Object.values(P)) p.bw = p.ch * p.perCh * p.eff

// ── 模型定义 ──
const M = {
  qwen9b:     { name: 'Qwen3.5-9B Q4', totalGB: 5.2, readGB: 5.2, moe: false },
  qwen35ba3b: { name: 'Qwen3.5-35B-A3B Q4', totalGB: 22.3, readGB: 2.2, moe: true },
  qwen122b:   { name: 'Qwen3.5-122B-A10B Q4', totalGB: 68, readGB: 5.5, moe: true },
  dsV41:      { name: 'DeepSeek V4.1 Flash Q4', totalGB: 276, readGB: 8, moe: true },
  dsV41fp8:   { name: 'DeepSeek V4.1 Flash FP8', totalGB: 552, readGB: 16, moe: true },
}

// ── 解码速度 ──
function decode(platform, model, hasGpu) {
  const scaledBW = ANCHOR_ACHIEVED * (platform.bw / ANCHOR.bw) * (hasGpu ? 1.0 : 0.82)
  const tps = scaledBW / model.readGB
  // 封顶只作用于"读取量小、被固定开销主导"的模型。
  // 判据：读取量 < 3GB 时，CPU 调度与内存延迟成为瓶颈，上限约 45 tok/s
  // （依据：E5 v3 类平台跑 30B-A3B 的社区实测多在 25–45）
  const cap = model.readGB < 3 ? 45 : 200
  return Math.min(tps, cap)
}

// ── 预填充速度（tok/s）──
function prefillTps(platform) {
  if (platform.amx) return 280      // AMX 实测锚点
  if (platform.avx512) return 150   // EPYC Zen3/4 AVX512
  return 75                         // Haswell AVX2
}

// ── 显存需求 ──
const GPU = { none: { name: '无 GPU', vram: 0, price: 0, power: 0 },
  v100x2: { name: '2× V100 16G', vram: 32, price: 2300, power: 500, note: 'sm_70，CUDA13 是最后支持版' },
  r3090x2: { name: '2× RTX 3090 24G', vram: 48, price: 11000, power: 700, note: 'Ampere，长期支持' },
}

console.log('═'.repeat(100))
console.log('  A. 平台规格（内存带宽决定一切）')
console.log('═'.repeat(100))
console.log('  平台'.padEnd(40) + '通道'.padStart(6) + '实际带宽'.padStart(10) + 'AMX'.padStart(6) + 'AVX512'.padStart(8) + '  年代')
console.log('  ' + '-'.repeat(96))
for (const p of Object.values(P)) {
  console.log('  ' + p.name.padEnd(40) + String(p.ch).padStart(6) + (p.bw.toFixed(0) + ' GB/s').padStart(10) +
    (p.amx ? '✓' : '—').padStart(6) + (p.avx512 ? '✓' : '—').padStart(8) + '  ' + p.year)
}

console.log('\n' + '═'.repeat(100))
console.log('  B. 整机方案：成本 × 能力')
console.log('═'.repeat(100))

const RAM = { 512: 4400, 1024: 8800 }

const BUILDS = [
  { id: 'B1', p: 'e5v3_ddr3', ramGB: 512, gpu: 'v100x2', label: '洋垃圾入门' },
  { id: 'B2', p: 'e5v3_ddr4', ramGB: 512, gpu: 'v100x2', label: 'DDR4 修正版' },
  { id: 'B3', p: 'epyc7002', ramGB: 512, gpu: 'v100x2', label: '★ 甜点' },
  { id: 'B4', p: 'epyc7002', ramGB: 512, gpu: 'r3090x2', label: '甜点+现代卡' },
  { id: 'B5', p: 'epyc7003', ramGB: 1024, gpu: 'r3090x2', label: '上探一档' },
  { id: 'B6', p: 'spr', ramGB: 1024, gpu: 'r3090x2', label: 'AMX 加速' },
  { id: 'B7', p: 'epyc9004', ramGB: 1024, gpu: 'r3090x2', label: 'DDR5 12通道' },
]
const MISC = 1200  // 机箱电源散热（按 700W-1kW 估）

const rows = []
for (const b of BUILDS) {
  const plat = P[b.p]
  const gpu = GPU[b.gpu]
  const total = plat.platPrice + RAM[b.ramGB] + gpu.price + MISC
  const power = plat.power + gpu.power
  const canRun = {
    dsV41: RAM[b.ramGB] >= 276,
    dsV41fp8: RAM[b.ramGB] >= 552,
    ds122b: RAM[b.ramGB] >= 68,
  }
  const tps = {
    qwen9b: decode(plat, M.qwen9b, gpu.vram > 0),
    qwen35ba3b: decode(plat, M.qwen35ba3b, gpu.vram > 0),
    qwen122b: decode(plat, M.qwen122b, gpu.vram > 0),
    dsV41: decode(plat, M.dsV41, gpu.vram > 0),
  }
  // 月电费（8h/天）
  const elec = (power / 1000) * 8 * 30 * 0.6
  rows.push({ ...b, plat, gpu, total, power, elec, tps, canRun, prefill: prefillTps(plat) })
}

console.log('  编号'.padEnd(5) + '配置'.padEnd(22) + '总价'.padStart(9) + '功耗'.padStart(7) +
  'V4.1F'.padStart(10) + '122B'.padStart(8) + '35B'.padStart(8) + '预填充64K'.padStart(11) + '  月电')
console.log('  ' + '-'.repeat(96))
for (const r of rows) {
  const prefillMin = (65536 / r.prefill / 60).toFixed(1)
  console.log('  ' + r.id.padEnd(5) + r.label.padEnd(22) + ('¥' + r.total.toLocaleString()).padStart(9) +
    (r.power + 'W').padStart(7) +
    (r.canRun.dsV41 ? r.tps.dsV41.toFixed(0) + ' tok/s' : '装不下').padStart(10) +
    (r.canRun.ds122b ? r.tps.qwen122b.toFixed(0) : '—').padStart(8) +
    r.tps.qwen35ba3b.toFixed(0).padStart(8) +
    (prefillMin + ' 分').padStart(11) + ('¥' + r.elec.toFixed(0)).padStart(7))
}

console.log('\n' + '═'.repeat(100))
console.log('  C. 单卡方案（对照用，跑不了 400GB 级）')
console.log('═'.repeat(100))
const CARDS = [
  { n: '你现有 2080Ti 11G', price: 0, vram: 11, bw: 616, note: '实测：9B 40.7 tok/s、64K 预填充 36.5 秒' },
  { n: '2080Ti 22G 魔改', price: 4000, vram: 22, bw: 616, note: '同速度，容量翻倍' },
  { n: '双 22G + NVLink 整机', price: 13400, vram: 44, bw: 616, note: '可跑 70B 级' },
  { n: 'RTX 3090 24G 二手', price: 5500, vram: 24, bw: 936, note: 'Ampere，长期支持' },
  { n: '2× 3090 24G', price: 11000, vram: 48, bw: 1872, note: '可跑 70B' },
  { n: 'DGX Spark 128G', price: 50000, vram: 119, bw: 273, note: '容量大但带宽低' },
  { n: 'M5 Max 128G', price: 36700, vram: 128, bw: 614, note: '同上' },
]
console.log('  方案'.padEnd(26) + '价格'.padStart(10) + '显存'.padStart(8) + '带宽'.padStart(10) + '  说明')
console.log('  ' + '-'.repeat(94))
for (const c of CARDS) {
  console.log('  ' + c.n.padEnd(26) + ('¥' + c.price.toLocaleString()).padStart(10) +
    (c.vram + 'G').padStart(8) + (c.bw + ' GB/s').padStart(10) + '  ' + c.note)
}

console.log('\n' + '═'.repeat(100))
console.log('  D. 按用途推荐')
console.log('═'.repeat(100))
console.log(`
  ┌─ 写代码 / 跑 Agent / 日常交互（你的主场景）────────────────────┐
  │ 推荐：现有 2080Ti 11G + 代码图谱工具                            │
  │ 理由：40.7 tok/s + 36 秒预填充，实测可跑 7/7 Agent 任务        │
  │ 升级：22G 魔改 ¥4,000（容量翻倍，速度不变，能开 1M 上下文）      │
  │ 花费：¥0 – ¥4,000                                              │
  └────────────────────────────────────────────────────────────────┘

  ┌─ 想跑 122B 级模型（质量上一个台阶）──────────────────────────────┐
  │ 推荐：2× 3090 24G（¥11,000）                                    │
  │ 理由：48G 显存 + 1,872 GB/s，能跑 70B 级，速度远快于洋垃圾      │
  │ 或：EPYC 7002 + 512G（¥9,000，无卡）—— 走 CPU，慢但省心         │
  └────────────────────────────────────────────────────────────────┘

  ┌─ 想跑 DeepSeek V4.1 Flash（400GB 级）─────────────────────────┐
  │ **只能上洋垃圾**。最低门槛：512GB 内存                          │
  │ 最便宜：E5 v3 双路 + 512G + 2×V100   ¥8,670 → 约 12 tok/s     │
  │ 推荐：  EPYC 7002 + 512G + 2×V100    ¥11,900 → 约 22 tok/s    │
  │ 关键：64K 预填充 6–14 分钟，**不能交互，只能批处理**            │
  └────────────────────────────────────────────────────────────────┘

  ┌─ 不在乎钱，要最快 ────────────────────────────────────────────┐
  │ Sapphire Rapids ×2 + 1TB + 2×3090  ¥42,000 → AMX 加速         │
  │ 预填充 64K 只需 3.9 分钟（AMX 280 tok/s）                       │
  │ 但比 EPYC 7002 贵 3.5 倍，速度只快 25%                          │
  └────────────────────────────────────────────────────────────────┘
`)

console.log('═'.repeat(100))
console.log('  E. 关键结论')
console.log('═'.repeat(100))
console.log(`
  1. 跑大 MoE 的关键是**内存通道数**，不是显卡
     E5 v3 8ch(两路共享) 78 GB/s → EPYC 7002 单路 8ch 147 GB/s → 快 1.9 倍
     显卡只负责 attention 和 shared expert，占 20% 计算量

  2. V100 是 2026 年的技术死胡同
     sm_70，CUDA 13 是最后支持版本，vLLM 已放弃，llama.cpp 要自己编译
     **同样的钱买 3090 更值**（Ampere，至少还能撑 3-5 年）

  3. "能装下" ≠ "能用"
     V4.1 Flash Q4 需 276GB 内存，512GB 平台装得下
     但 64K 预填充要 6-14 分钟 —— 这是 CPU 推理的硬伤
     
  4. 你现有配置已经覆盖 90% 的场景
     2080Ti 11G 跑 9B：实测 40.7 tok/s（64K）、7/7 Agent 任务通过
     洋垃圾方案唯一的独优点是"能装 400GB"
     代价：V4.1F 解码 12-22 tok/s（约慢 2-3 倍），
           预填充 64K 要 7-15 分钟（慢 12-25 倍）—— 这才是不能交互的真正原因
`)
