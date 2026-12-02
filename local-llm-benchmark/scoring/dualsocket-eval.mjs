/**
 * 修正版：双路 X99（单板双 CPU）跑 500GB 内存方案
 *
 * 更正：这是一块主板上的两颗 CPU，走 QPI 互联，不是两块板子走网线。
 *       500GB 是同一个地址空间，模型不需要"跨网络"。
 *
 * 真正的瓶颈变成 NUMA：跨 CPU 访问远端内存要过 QPI，带宽掉一截。
 */

console.log('═'.repeat(94))
console.log('  硬件真相：双路 X99 + E5 v3')
console.log('═'.repeat(94))

const DDR4_2133 = 2133 * 8 / 1000   // 17.06 GB/s per channel
const perCPU_Channels = 4
const perCPU_Theory = perCPU_Channels * DDR4_2133
const QPI_PerDirection = 16         // GB/s，QPI 2.0 8GT/s 单链路单方向

console.log(`  每颗 E5 v3 管 ${perCPU_Channels} 条内存通道`)
console.log(`  单 CPU 本地内存   理论 ${perCPU_Theory.toFixed(1)} GB/s（4×DDR4-2133）`)
console.log(`  整板合计          理论 ${(perCPU_Theory * 2).toFixed(1)} GB/s（8 通道）`)
console.log(`  实际达成          约 ${(perCPU_Theory * 2 * 0.65).toFixed(0)} GB/s（老内存控制器）`)
console.log()
console.log(`  跨 CPU 走 QPI     约 ${QPI_PerDirection}–${QPI_PerDirection * 2} GB/s`)
console.log(`    → 跨路访问比本地慢 ${(perCPU_Theory * 0.65 / QPI_PerDirection).toFixed(1)}–${(perCPU_Theory * 0.65 / (QPI_PerDirection * 2)).toFixed(1)} 倍`)
console.log()
console.log('  ⚠ 这和"两块板走网线"是完全不同的量级：')
console.log(`     网线 1GbE      = 0.125 GB/s（慢 350 倍）`)
console.log(`     QPI 跨路访问   = ${QPI_PerDirection} GB/s（慢 ${(perCPU_Theory * 0.65 / QPI_PerDirection).toFixed(0)} 倍）`)
console.log(`     → 我上一条说"跨板慢 710 倍"是错的，实际 NUMA 惩罚只有 ${(perCPU_Theory * 0.65 / QPI_PerDirection).toFixed(0)} 倍`)

// ── 有效带宽模型 ──
// 模型权重大于单节点内存时，必须跨 NUMA 分布。
// 解码时约一半权重在远端（llama.cpp 有 --numa distribute）
const LOCAL_EFF = perCPU_Theory * 0.65       // ~44 GB/s
const REMOTE_EFF = QPI_PerDirection          // ~16 GB/s
const MIXED_EFF = (LOCAL_EFF + REMOTE_EFF) / 2  // 跨节点分布时的平均

console.log('\n' + '═'.repeat(94))
console.log('  解码速度：按模型是否超出单节点内存分两种情形')
console.log('═'.repeat(94))
console.log(`  情形 A  模型 ≤ 单节点内存（~250GB）→ 可全放本地，带宽 ${LOCAL_EFF.toFixed(0)} GB/s`)
console.log(`  情形 B  模型 > 单节点内存         → 必须跨 NUMA，有效带宽 ${MIXED_EFF.toFixed(0)} GB/s`)
console.log()

const CASES = [
  { n: 'DeepSeek V4.1 Flash 400GB 稠密', readGB: 400, memGB: 400, moe: false },
  { n: '400GB MoE，激活 ~10B Q4', readGB: 5, memGB: 400, moe: true },
  { n: '400GB MoE，激活 ~40B Q4', readGB: 20, memGB: 400, moe: true },
  { n: 'Qwen3.5-122B-A10B Q4（68GB）', readGB: 5.5, memGB: 68, moe: true },
  { n: 'Qwen3.5-35B-A3B Q4（22GB）', readGB: 2.2, memGB: 22, moe: true },
  { n: 'Qwen3.5-9B Q4（5.2GB）', readGB: 5.2, memGB: 5.2, moe: false },
]
const CPU_MOE_PENALTY = 0.55

console.log('  模型'.padEnd(34) + '读取'.padStart(7) + '带宽'.padStart(8) + '解码'.padStart(12) + '  判定')
console.log('  ' + '-'.repeat(88))
for (const c of CASES) {
  const bw = c.memGB > 250 ? MIXED_EFF : LOCAL_EFF
  let tps = (bw / c.readGB) * (c.moe ? CPU_MOE_PENALTY : 1)
  const v = tps >= 20 ? '✅ 可用' : tps >= 8 ? '⚠ 偏慢但能跑' : tps >= 2 ? '❌ 仅批处理' : '❌ 不可用'
  console.log('  ' + c.n.padEnd(34) + (c.readGB + 'G').padStart(7) +
    (bw.toFixed(0)).padStart(8) + (tps.toFixed(2) + ' tok/s').padStart(12) + '  ' + v)
}
console.log(`\n  对照：2080 Ti 跑 9B = 40.7 tok/s（GPU 带宽 616 GB/s）`)

console.log('\n' + '═'.repeat(94))
console.log('  预填充：CPU 才是真正的短板（计算密集，不看带宽）')
console.log('═'.repeat(94))
console.log(`
  E5 v3 是 2014 年 Haswell，单核性能约等于 2026 年中端 CPU 的 1/4–1/5。
  双路合计 24–36 核，但 AVX2 吞吐和现代 CPU 差得远。

  乐观（小 MoE，激活少）  ~40 tok/s
  悲观（大稠密，全权重）  ~8 tok/s

  输入 8K    → ${(8192 / 40).toFixed(0)}–${(8192 / 8).toFixed(0)} 秒
  输入 32K   → ${(32768 / 40 / 60).toFixed(1)}–${(32768 / 8 / 60).toFixed(1)} 分钟
  输入 64K   → ${(65536 / 40 / 60).toFixed(1)}–${(65536 / 8 / 60).toFixed(1)} 分钟

  对比：2080 Ti 64K 预填充 = 36.5 秒（实测）→ 这里慢 ${Math.round(65536 / 40 / 36.5)}–${Math.round(65536 / 8 / 36.5)} 倍
`)

console.log('═'.repeat(94))
console.log('  成本：这次算对了')
console.log('═'.repeat(94))
const items = [
  ['双路 X99 主板（二手，单块）', 800],
  ['E5 v3 ×2（二手，如 2680v3）', 600],
  ['32GB DDR4 ECC RDIMM ×16 = 512GB', 4800],
  ['电源 750W（二手服务器电源）', 400],
  ['机箱 + 散热 + 线材', 600],
  ['存储（系统盘 512G + 模型盘 4T）', 900],
]
const total = items.reduce((s, [, p]) => s + p, 0)
console.log(`  合计 ¥${total.toLocaleString()}`)
for (const [n, p] of items) console.log(`    ${n.padEnd(40)} ¥${String(p).padStart(5)}`)

console.log('\n' + '═'.repeat(94))
console.log('  和你现有方案的正面对比')
console.log('═'.repeat(94))
const ALT = [
  { n: '你现在的 2080Ti 11G', price: 0, bw: 616, mem: 11, tps9B: 40.7 },
  { n: '2080Ti 22G 魔改', price: 4000, bw: 616, mem: 22, tps9B: 40.7 },
  { n: '双路 X99 + 512GB', price: total, bw: 44, mem: 512, tps9B: 0 },
]
console.log('  方案'.padEnd(24) + '价格'.padStart(9) + '带宽'.padStart(8) + '内存'.padStart(8) + '  能跑 9B 吗')
console.log('  ' + '-'.repeat(80))
for (const a of ALT) {
  const tps = a.tps9B || ((a.bw / 5.24) * 0.55).toFixed(1)
  console.log('  ' + a.n.padEnd(24) + ('¥' + a.price).padStart(9) + (a.bw + 'GB/s').padStart(8) +
    (a.mem + 'G').padStart(8) + '  ' + (tps > 30 ? '✅ ' + tps + ' tok/s' : '⚠ ' + tps + ' tok/s'))
}

console.log('\n' + '═'.repeat(94))
console.log('  结论（修正后）')
console.log('═'.repeat(94))
console.log(`
  ✅ 这个方案比我说得可行 —— 单块双路板，500GB 是同一地址空间：
     · DeepSeek V4.1 Flash 那种 400GB 模型**确实装得下**，不需要跨网络
     · 但如果它是稠密模型，400GB 每 token 全读一遍 →
       混合 NUMA 带宽 30 GB/s ÷ 400GB = **0.08 tok/s**，12 秒一个字
     · 只有它足够稀疏（激活 10B 左右）才有 3.3 tok/s —— 仍然只够批处理

  ⚠ 所以关键不是"装不装得下"，而是"这个模型够不够稀疏"。
     DeepSeek V4.1 Flash 如果是 MoE 且激活参数量小，1 万块这套能跑；
     如果是稠密 400GB，装了也动不了。

  💡 这套配置真正的甜点：
     · 跑 ≤250GB 的中大型 MoE（如 122B-A10B 68GB）→ 约 4.4 tok/s
     · 做离线批量任务、数据生成、夜间跑批
     · 不适合交互

  和你的 11GB 卡比：
     它给你"能装 500GB"但慢 9 倍（4.4 vs 40.7）；
     你的卡给你"只能装 11GB"但快 9 倍。
     **是两种不同的机器，不是谁替代谁。**
`)
