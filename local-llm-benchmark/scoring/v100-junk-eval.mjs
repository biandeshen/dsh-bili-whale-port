/**
 * 双路 E5-2698B v3 + 512GB DDR3 + 2× Tesla V100 16GB 方案评估
 *
 * 重点核实三件事：
 *   ① E5 v3 + DDR3 是否成立（硬件事实）
 *   ② V100 (sm_70 Volta) 在 2026 年还能不能用（技术时点）
 *   ③ 32GB 显存 + 512GB 内存 混合跑 400GB 模型，实际速度多少
 */

const GiB = 1024 ** 3

// ── ① 平台核实 ──
console.log('═'.repeat(94))
console.log('  ① E5 v3 + DDR3：成立，但有个坑')
console.log('═'.repeat(94))
console.log(`
  Haswell-EP（E5 v3）**官方同时支持 DDR3 和 DDR4**，这不是魔改：
    · DDR3 版本只在服务器平台用过（ASRock Rack 等）
    · X99 主板有 DDR3 版本（如 X99-XD3/XD4 这类国产板）

  ⚠ 坑在这里：
    · **E5 v4 不支持 DDR3** —— 只能 v3
    · DDR3 的 E5 v3 内存通道仍是 4 通道，但频率只到 **DDR3-1866**
    · DDR3-1866 单通道 14.9 GB/s（DDR4-2133 是 17.06）
    · 所以 512GB DDR3 平台的带宽比 DDR4 版本**低 13%**
`)

const DDR3_1866 = 1866 * 8 / 1000   // 14.93 GB/s
const perCPU_4ch = DDR3_1866 * 4    // 59.7 GB/s
const total8ch = perCPU_4ch * 2     // 119.4 GB/s
const realistic = total8ch * 0.65   // 老内存控制器达成率

console.log(`  单 CPU 4 通道 DDR3-1866   理论 ${perCPU_4ch.toFixed(1)} GB/s`)
console.log(`  整板 8 通道               理论 ${total8ch.toFixed(1)} GB/s`)
console.log(`  实际达成（65%）           ${realistic.toFixed(0)} GB/s`)
console.log(`  对照 DDR4-2133 版本       ${(total8ch * (2133/1866) * 0.65).toFixed(0)} GB/s → DDR3 低 ${((1 - 1866/2133) * 100).toFixed(0)}%`)
console.log()
console.log(`  NUMA 跨路（QPI）          约 16–32 GB/s`)

// ── ② V100 技术时点 ──
console.log('\n' + '═'.repeat(94))
console.log('  ② Tesla V100：2026 年买它是买"技术死胡同"')
console.log('═'.repeat(94))
console.log(`
  V100 = Volta 架构，compute capability **sm_70**（2017 年发布）

  2026 年的现实：
    · NVIDIA 驱动分支 **590 起弃用 Volta**
    · **CUDA 13 是最后一个支持 sm_70 的 toolkit**
    · **vLLM 已放弃 Volta**
    · **llama.cpp 预编译二进制不再包含 Volta** → 必须从源码编译
    · **无 BF16、无 FP8**（只有 FP16 + INT8）

  这意味着什么：
    · 现在能用，但每次升级驱动/CUDA 都要重新确认
    · 一旦 CUDA 14 发布，可能彻底断供
    · 二手 V100 便宜，正是因为这个
`)

const V100_BW = 900   // GB/s HBM2
console.log(`  V100 硬件本身不弱：HBM2 ${V100_BW} GB/s`)
console.log(`    比你的 2080 Ti（616 GB/s）还高 ${((V100_BW/616-1)*100).toFixed(0)}%`)
console.log(`    但只有 16GB 显存/张 × 2 = 32GB`)
console.log()
console.log(`  32GB 装得下什么？`)
console.log(`    · 400GB 模型：❌ 只能放 8% 的层`)
console.log(`    · 122B-A10B Q4 (68GB)：❌ 装不下`)
console.log(`    · 35B-A3B Q4 (22GB)：✅ 装得下`)

// ── ③ 混合推理的真实速度 ──
console.log('\n' + '═'.repeat(94))
console.log('  ③ 混合跑：512GB 内存 + 32GB 显存 = 实际能跑多快')
console.log('═'.repeat(94))
console.log('  模型太大时，llama.cpp 只能把少数层放显存，其余在 CPU 内存\n')

// 显存能放多少层（按每层权重体积估）
const SCENARIOS = [
  { n: '400GB 稠密模型', totalGB: 400, readGB: 400, moe: false, layers: 80 },
  { n: '400GB MoE 激活 10B', totalGB: 400, readGB: 5, moe: true, layers: 80 },
  { n: '122B-A10B Q4 (68GB)', totalGB: 68, readGB: 5.5, moe: true, layers: 64 },
  { n: '35B-A3B Q4 (22GB)', totalGB: 22, readGB: 2.2, moe: true, layers: 48 },
]

const VRAM_TOTAL = 32
console.log('  模型'.padEnd(28) + '总大小'.padStart(8) + '显存占比'.padStart(10) + '解码'.padStart(12) + '  判定')
console.log('  ' + '-'.repeat(76))

const CPU_MOE_PENALTY = 0.55
// V100 的实测达成率：老卡 + PCIe 3.0 + MoE 专家路由散射
// 参考：2080Ti 实测 eff=38%（32K）/ 57%（更短），MoE 再乘 0.33
const V100_REAL = 0.42
const MOE_REAL_PENALTY = 0.40
// 关键修正：混合推理的时间是"串行相加"，不是带宽加权平均。
// 每层要么在 GPU 要么在 CPU，一个 token 要等全部层跑完：
//   t_token = t_gpu_part + t_cpu_part
// GPU 部分：层数占比 × 读取量 ÷ GPU带宽
// CPU 部分：剩余层数占比 × 读取量 ÷ CPU带宽
// 所以有效速度 = 1 / (gpuFraction/BW_gpu + cpuFraction/BW_cpu)
for (const s of SCENARIOS) {
  const vramFraction = Math.min(1, VRAM_TOTAL / s.totalGB)
  const cpuFraction = 1 - vramFraction
  // 读取量按层比例分配
  const gpuRead = s.readGB * vramFraction
  const cpuRead = s.readGB * cpuFraction
  // 时间相加
  const tGpu = gpuRead / V100_BW
  const tCpu = cpuRead / realistic
  const tTotal = tGpu + tCpu
  // 先算理论上界，再乘实测达成率
  let tps = (1 / tTotal)
  tps *= vramFraction > 0.9 ? V100_REAL : CPU_MOE_PENALTY
  if (s.moe) tps *= MOE_REAL_PENALTY
  // 跨 PCIe 传激活值（每 token 单向一次），32GB 显存的情况下约 0.1-0.3 ms
  const pciePerTokenMs = cpuFraction > 0 && cpuFraction < 1 ? 0.25 : 0
  tps = 1000 / (1000 / tps + pciePerTokenMs)
  const verdict = tps >= 20 ? '✅ 可用' : tps >= 8 ? '⚠ 偏慢' : tps >= 2 ? '❌ 仅批处理' : '❌ 不可用'
  console.log('  ' + s.n.padEnd(28) + (s.totalGB + 'G').padStart(8) +
    (Math.round(vramFraction * 100) + '%').padStart(10) +
    (tps.toFixed(2) + ' tok/s').padStart(12) + '  ' + verdict)
}

console.log('\n' + '═'.repeat(94))
console.log('  ④ 成本核算（按用户给的区间）')
console.log('═'.repeat(94))
const low = {
  cpu: 100, mb: 150, mem: 3000, gpu: 1040 + 630, misc: 1000,
}
const high = {
  cpu: 170, mb: 500, mem: 6000, gpu: 3600, misc: 2000,
}
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0)
console.log('  项目'.padEnd(26) + '低价'.padStart(10) + '高价'.padStart(10))
console.log('  ' + '-'.repeat(60))
const rows = [
  ['CPU 双路 E5-2698B v3', low.cpu, high.cpu],
  ['主板 X99 双路', low.mb, high.mb],
  ['**512GB DDR3 ECC**', low.mem, high.mem],
  ['V100 ×2（+转接板）', low.gpu, high.gpu],
  ['电源/机箱/散热', low.misc, high.misc],
]
for (const [n, a, b] of rows) console.log('  ' + n.padEnd(26) + String(a).padStart(10) + String(b).padStart(10))
console.log('  ' + '-'.repeat(60))
console.log('  ' + '合计'.padEnd(26) + String(sum(low)).padStart(10) + String(sum(high)).padStart(10))
console.log()
console.log(`  内存占比：${(low.mem/sum(low)*100).toFixed(0)}% – ${(high.mem/sum(high)*100).toFixed(0)}%  ← 最脆弱的一项`)

// ── 电费 ──
console.log('\n' + '═'.repeat(94))
console.log('  ⑤ 电费：按 8h/天、0.6 元/度')
console.log('═'.repeat(94))
const W_IDLE = 250, W_LOAD = 850
const hours = 8, price = 0.6
const monthly = (W_LOAD / 1000) * hours * 30 * price
console.log(`  满载 ${W_LOAD}W × ${hours}h/天 × 30天 × ${price}元/度 = **¥${monthly.toFixed(0)}/月**`)
console.log(`  年电费 ¥${(monthly * 12).toFixed(0)}（不含 24h 常驻情形）`)
console.log(`  若 24h 常驻：¥${((W_LOAD/1000)*24*30*price).toFixed(0)}/月`)

// ── 性价比排行 ──
console.log('\n' + '═'.repeat(94))
console.log('  ⑥ 性价比排行：和其他方案横向比')
console.log('═'.repeat(94))
console.log('  （按"能跑 35B-A3B 级模型"的能力对齐，因为这是唯一都能跑的档位）\n')

const PLANS = [
  { n: '洋垃圾双路 + 2× V100', price: sum(low), bw: V100_BW, note: '35B 全进 32G 显存' },
  { n: '洋垃圾双路 + 512G（无卡）', price: 8100, bw: realistic, note: '纯 CPU' },
  { n: '2080Ti 22G 魔改', price: 4000, bw: 616, note: '现有平台升级' },
  { n: '双 22G NVLink 整机', price: 13400, bw: 616, note: '双卡可跑 70B' },
  { n: '二手 3090 24G ×1', price: 5500, bw: 936, note: '' },
  { n: '二手 3090 24G ×2', price: 11000, bw: 1872, note: '可跑 70B' },
  { n: 'DGX Spark 128G', price: 50000, bw: 273, note: '' },
  { n: 'M5 Max 128G', price: 36700, bw: 614, note: '' },
]

console.log('  方案'.padEnd(28) + '价格'.padStart(10) + '有效带宽'.padStart(11) + '跑35B解码'.padStart(12) + '  备注')
console.log('  ' + '-'.repeat(92))
for (const p of PLANS) {
  // 35B-A3B Q4: 读 2.2GB
  const tps = (p.bw / 2.2) * (p.bw > 700 ? V100_REAL * MOE_REAL_PENALTY : 0.55 * 0.40)
  console.log('  ' + p.n.padEnd(28) + ('¥' + p.price).padStart(10) +
    (p.bw.toFixed(0) + ' GB/s').padStart(11) + (tps.toFixed(1) + ' tok/s').padStart(12) + '  ' + p.note)
}
