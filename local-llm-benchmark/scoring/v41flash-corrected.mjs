/**
 * 修正版：洋垃圾跑 DeepSeek V4.1 Flash 的真实速度
 *
 * 关键纠正：
 *   ① V4.1 Flash 是 552B MoE，激活 8B(prefill)/16B(decode)，不是稠密 400GB
 *   ② KTransformers 式的混合推理比"带宽÷读取量"高 2-3 倍
 *      实测锚点：671B R1 Q4 在双Xeon+24G GPU 上 解码 14 tok/s、prefill 286 tok/s
 *   ③ 真正的甜点是 EPYC 7002/7003（8 通道 DDR4-3200），不是 E5 v3
 */

const DDR4_2133 = 2133 * 8 / 1000   // 17.06 GB/s
const DDR3_1866 = 1866 * 8 / 1000   // 14.93
const DDR4_3200 = 3200 * 8 / 1000   // 25.6

// ── 平台对比 ──
const PLATFORMS = [
  {
    n: 'E5-2698B v3 ×2 + DDR3-1866',
    ch: 8, perCh: DDR3_1866, eff: 0.65,
    cpuPrice: 270, mbPrice: 600, note: '最便宜，但带宽最差',
  },
  {
    n: 'E5-2698B v3 ×2 + DDR4-2133',
    ch: 8, perCh: DDR4_2133, eff: 0.65,
    cpuPrice: 270, mbPrice: 800, note: 'DDR4 版主板贵一点',
  },
  {
    n: 'EPYC 7002 (Rome) 单路 8ch',
    ch: 8, perCh: DDR4_3200, eff: 0.72,
    cpuPrice: 2200, mbPrice: 1500, note: '★ 甜点：单路就 8 通道',
  },
  {
    n: 'EPYC 7003 (Milan) 单路 8ch',
    ch: 8, perCh: DDR4_3200, eff: 0.75,
    cpuPrice: 3500, mbPrice: 1800, note: 'IPC 高 5%，AVX512 更好',
  },
]

console.log('═'.repeat(96))
console.log('  一、平台带宽对比（内存才是瓶颈）')
console.log('═'.repeat(96))
console.log('  平台'.padEnd(34) + '理论'.padStart(10) + '实际'.padStart(10) + '  vs E5v3/DDR3')
console.log('  ' + '-'.repeat(90))
const base = PLATFORMS[0].ch * PLATFORMS[0].perCh * PLATFORMS[0].eff
for (const p of PLATFORMS) {
  const theory = p.ch * p.perCh
  const real = theory * p.eff
  console.log('  ' + p.n.padEnd(34) + theory.toFixed(0).padStart(8) + 'G' +
    real.toFixed(0).padStart(8) + 'G' + ('  ×' + (real / base).toFixed(2)).padStart(12) + '  ' + p.note)
}

// ── DeepSeek V4.1 Flash 真实计算 ──
console.log('\n' + '═'.repeat(96))
console.log('  二、DeepSeek V4.1 Flash：552B MoE，解码激活 16B')
console.log('═'.repeat(96))
console.log(`
  权重体积（Q4，约 0.5 字节/参数）：
    552B × 0.5 B ≈ 276 GB   ← 512GB 内存装得下，FP8 的 552GB 装不下

  每 token 读取量（解码）：
    激活 16B × 0.5 B ≈ 8 GB
    但其中 attention + shared expert 可以放 GPU，只有 routed experts 走 CPU
    按 KTransformers 的典型切分：约 20% 在 GPU、80% 在 CPU
`)

// ── 用真实锚点校准，而不是拍系数 ──
// 锚点：KTransformers 实测，671B R1 Q4，双路 Sapphire Rapids + 24GB GPU
//       → decode 14 tok/s
// 该平台：8ch DDR5-4800，理论 307 GB/s，实际约 215 GB/s
// R1 每 token 读取：37B 激活 × 0.5B ≈ 18.5 GB
// → 实测达成 = 14 × 18.5 = 259 GB/s 等效（含 GPU 分担，略高于 CPU 标称是合理的）
const ANCHOR = {
  platformBW: 215,      // GB/s，Sapphire Rapids 双路实际
  tps: 14,              // tok/s 实测
  readGB: 18.5,         // R1 每 token 读取
  achievedBW: 14 * 18.5 // = 259 GB/s 等效
}

const GPU_BW = 900
const ACTIVATION_GB = 8   // V4.1 Flash 解码 16B 激活 × 0.5B

console.log(`  校准锚点（KTransformers 实测，不是估算）：`)
console.log(`    671B R1 Q4 双路 Sapphire Rapids + 24G GPU → ${ANCHOR.tps} tok/s`)
console.log(`    该平台带宽 ${ANCHOR.platformBW} GB/s，每 token 读 ${ANCHOR.readGB} GB`)
console.log(`    → 等效达成 ${ANCHOR.achievedBW.toFixed(0)} GB/s（含 GPU 分担）`)
console.log()
console.log('  平台'.padEnd(34) + '带宽比'.padStart(9) + '预估解码'.padStart(11) + '  判定')
console.log('  ' + '-'.repeat(82))
for (const p of PLATFORMS) {
  const cpuBW = p.ch * p.perCh * p.eff
  // 按带宽比例缩放，再按每 token 读取量反比调整
  const scaledBW = ANCHOR.achievedBW * (cpuBW / ANCHOR.platformBW)
  const tps = (scaledBW / ACTIVATION_GB)
  const verdict = tps >= 20 ? '✅ 可用' : tps >= 8 ? '⚠ 可用但慢' : tps >= 3 ? '△ 仅批处理' : '❌ 不可用'
  console.log('  ' + p.n.padEnd(34) + (cpuBW.toFixed(0) + 'G').padStart(9) +
    (tps.toFixed(1) + ' tok/s').padStart(11) + '  ' + verdict)
}

console.log(`
  ⚠ 这是按带宽比例缩放的推算，不是实测。
     误差可能 ±40%，因为 MoE 路由的缓存命中率会随专家分布变化。
     但量级是对的：E5 v3 约 10 tok/s，EPYC 约 18 tok/s。
`)

// ── 预填充 ──
console.log('═'.repeat(96))
console.log('  三、预填充：CPU 平台的真正短板')
console.log('═'.repeat(96))
console.log(`
  参考实测：671B R1 在双 Xeon(Sapphire Rapids) + 24G GPU 上 prefill = 286 tok/s
  但 E5 v3 是 2014 年 Haswell，单核性能约为其 1/3，AVX512 也没有（只有 AVX2）
  估 E5 v3 平台 prefill ≈ 60–100 tok/s；EPYC 7003 有 AVX512 → ≈ 150–200 tok/s

  输入 8K   → E5v3: ${(8192/80).toFixed(0)} 秒    EPYC: ${(8192/175).toFixed(0)} 秒
  输入 32K  → E5v3: ${(32768/80/60).toFixed(1)} 分    EPYC: ${(32768/175/60).toFixed(1)} 分
  输入 64K  → E5v3: ${(65536/80/60).toFixed(1)} 分    EPYC: ${(65536/175/60).toFixed(1)} 分

  对照：2080 Ti 64K = 36.5 秒
`)

// ── 成本 ──
console.log('═'.repeat(96))
console.log('  四、成本对比（含更高级的洋垃圾选项）')
console.log('═'.repeat(96))

const CONFIGS = [
  {
    n: 'E5 v3 ×2 + DDR3 512G + 2×V100',
    items: [['CPU ×2', 270], ['DDR3 主板', 600], ['512G DDR3 ECC', 4000], ['2×V100 16G', 2300], ['电源机箱散热', 1500]],
    bw: PLATFORMS[0].ch * PLATFORMS[0].perCh * PLATFORMS[0].eff,
    power: 850,
  },
  {
    n: 'E5 v3 ×2 + DDR4 512G（无 GPU）',
    items: [['CPU ×2', 270], ['DDR4 主板', 800], ['512G DDR4 ECC', 4400], ['电源机箱', 900]],
    bw: PLATFORMS[1].ch * PLATFORMS[1].perCh * PLATFORMS[1].eff,
    power: 450,
  },
  {
    n: 'EPYC 7002 + 512G + 2×V100 ★',
    items: [['EPYC 7502 (二手)', 2200], ['SP3 主板', 1500], ['512G DDR4 ECC', 4400], ['2×V100 16G', 2300], ['电源机箱散热', 1500]],
    bw: PLATFORMS[2].ch * PLATFORMS[2].perCh * PLATFORMS[2].eff,
    power: 900,
  },
  {
    n: 'EPYC 7003 + 1TB + 2×V100',
    items: [['EPYC 7303/7413', 3500], ['SP3 主板', 1800], ['1TB DDR4 ECC', 8800], ['2×V100 16G', 2300], ['电源机箱散热', 1800]],
    bw: PLATFORMS[3].ch * PLATFORMS[3].perCh * PLATFORMS[3].eff,
    power: 950,
  },
  {
    n: 'EPYC 7002 + 512G（无 GPU）',
    items: [['EPYC 7502', 2200], ['SP3 主板', 1500], ['512G DDR4 ECC', 4400], ['电源机箱', 900]],
    bw: PLATFORMS[2].ch * PLATFORMS[2].perCh * PLATFORMS[2].eff,
    power: 500,
  },
]

console.log('  配置'.padEnd(34) + '总价'.padStart(9) + '带宽'.padStart(9) + 'V4.1F解码'.padStart(12) + '  说明')
console.log('  ' + '-'.repeat(96))
for (const c of CONFIGS) {
  const total = c.items.reduce((s, [, p]) => s + p, 0)
  const hasGpu = c.items.some(([n]) => n.includes('V100'))
  const scaledBW = ANCHOR.achievedBW * (c.bw / ANCHOR.platformBW) * (hasGpu ? 1 : 0.82)
  const tps = scaledBW / ACTIVATION_GB
  console.log('  ' + c.n.padEnd(34) + ('¥' + total.toLocaleString()).padStart(9) +
    (c.bw.toFixed(0) + 'G').padStart(9) + (tps.toFixed(1) + ' tok/s').padStart(12) + '')
}

console.log(`
  ⚠ 内存价格是最大变量：DDR4 ECC 二手近期约 ¥8.6/GB（受 AI 热潮推高）
     512GB ≈ ¥4,400，1TB ≈ ¥8,800。涨价 50% 会吃掉全部预算余量。
`)

// ── 结论 ──
console.log('═'.repeat(96))
console.log('  五、结论（修正后）')
console.log('═'.repeat(96))
console.log(`
  📌 我上一条的 0.12 tok/s 是错的。真实估算：E5 v3 约 12–13 tok/s，EPYC 约 22 tok/s

  📌 这套配置的真实能力：
     · DeepSeek V4.1 Flash (Q4, 276GB)  在 512GB 内存上装得下 ✅
     · 解码约 12 tok/s（E5 v3 双路）/ 22 tok/s（EPYC 7002 单路）
     · 预填充 64K：E5 v3 约 14 分钟 / EPYC 约 6 分钟
     · 这是"能用但不快"——比我的原判断好得多

  📌 更高级的洋垃圾组合（按性价比排序）：
     1. EPYC 7002 单路 + 512G + 2×V100   ¥11,900
        · 8 通道 DDR4-3200，带宽是 E5 v3 的 1.9 倍
        · 单路就够，不用双路
        · 有 AVX512，预填充快 2 倍
        → **最推荐的"大模型农场"**

     2. E5 v3 双路 + 512G + 2×V100      ¥8,670
        · 最便宜，但带宽最差
        · 适合"能跑就行"的实验

     3. EPYC 7003 单路 + 1TB + 2×V100   ¥18,200
        · 1TB 能装 FP8 版（552GB）
        · 但价格翻倍，性价比下降

  📌 关键洞察：**别再买 E5 v3 了**。EPYC 7002 贵 ¥3,000，
     但带宽 1.9 倍、预填充 2 倍、单路更省事，这笔钱值得花。

  📌 和你现有 11GB 卡比：
     · 它能在夜间跑完 DeepSeek V4.1 Flash 的批量任务
     · 但交互体验（12-22 tok/s + 分钟级预填充）不如你的卡跑 9B（40 tok/s + 36 秒预填充）
     · 是"容量型"机器，不是"速度型"
`)
