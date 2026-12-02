/**
 * 评估"洋垃圾 500G 内存跑 DeepSeek V4.1 Flash"方案
 *
 * 该方案（来自评论区）：两块双路 X99 主板 + E5 v3 + ~500GB DDR4 ECC，
 * 总价约 1 万元人民币。目标：装下 400GB 级的 DeepSeek V4.1 Flash。
 *
 * 评估的关键不是"装不装得下"，而是"装下之后能不能用"。
 */

const GBs_PER_CHANNEL_DDR4_2133 = 2133 * 8 / 1000  // 17.06 GB/s

console.log('═'.repeat(94))
console.log('  一、硬件规格核算（E5 v3 平台）')
console.log('═'.repeat(94))

// E5 v3 = Haswell-EP 2014，DDR4-2133 官方，每路 4 通道
const perSocket = 4 * GBs_PER_CHANNEL_DDR4_2133
console.log(`  单路 E5 v3（4 通道 DDR4-2133）   理论 ${perSocket.toFixed(1)} GB/s`)
console.log(`  单块双路主板（8 通道）            理论 ${(perSocket * 2).toFixed(1)} GB/s`)
console.log(`  两块主板合计（4 路 16 通道）       理论 ${(perSocket * 4).toFixed(1)} GB/s`)
console.log()
console.log('  实际达成率（老平台内存控制器、NUMA 跨路）：55–70%')
const realistic = {
  单块双路: perSocket * 2 * 0.65,
  两块合计: perSocket * 4 * 0.65,
}
console.log(`    → 单块双路实际 约 ${realistic.单块双路.toFixed(0)} GB/s`)
console.log(`    → 两块合计实际 约 ${realistic.两块合计.toFixed(0)} GB/s（前提：能当一台用）`)
console.log()
console.log(`  对照：2080 Ti 单卡 ${616} GB/s`)
console.log(`    单块双路 = 卡带宽的 ${(realistic.单块双路 / 616 * 100).toFixed(0)}%`)
console.log(`    两块合计 = 卡带宽的 ${(realistic.两块合计 / 616 * 100).toFixed(0)}%`)

console.log('\n' + '═'.repeat(94))
console.log('  二、"两块主板并联"这句话的技术真相')
console.log('═'.repeat(94))
console.log(`
  他说"双路 X99 出厂就是这样"——这句是对的，**单块板子确实双路**。
  但"两块板子并联成一台"是另一回事：

    ① 服务器主板的两个 CPU 之间有 QPI 互联（~9.6 GT/s），这是硬件级的
    ② 两块独立主板之间**没有任何高速互联**，只有网线
       · 1GbE  = 0.125 GB/s
       · 10GbE = 1.25 GB/s
    ③ llama.cpp 的 RPC 分布式推理会走这条网络

  后果：如果模型跨两块板子，网络带宽成为瓶颈：
    1GbE  → 比单板内存慢 ${Math.round(realistic.单块双路 / 0.125)} 倍
    10GbE → 比单板内存慢 ${Math.round(realistic.单块双路 / 1.25)} 倍

  ⚠ 所以真正的可用配置是：
     · 每个板子独立跑一个模型（各 250GB）
     · 或者模型必须 ≤ 250GB 才不跨板
     "500G 一个大模型"在 1GbE 下基本不成立。
`)

console.log('═'.repeat(94))
console.log('  三、解码速度：这才是致命处')
console.log('═'.repeat(94))
console.log('  生成一个 token 要把"该读的权重"读一遍，速度 = 带宽 ÷ 读取量\n')

const CASES = [
  { n: '400GB 稠密模型 Q4（如 DeepSeek V4.1 若为稠密）', readGB: 400, note: '全权重都要读' },
  { n: '400GB MoE，激活 ~40B Q4', readGB: 20, note: 'MoE 只读激活专家' },
  { n: '400GB MoE，激活 ~10B Q4', readGB: 5, note: '更稀疏' },
  { n: 'Qwen3.5-122B-A10B Q4（68GB）', readGB: 5.5, note: '装得下' },
  { n: 'Qwen3.5-35B-A3B Q4（22GB）', readGB: 2.2, note: '装得下' },
]
// CPU 解码的 MoE 散射惩罚更重（无 GPU 的专家路由/缓存优化），这里乘 0.55
const CPU_MOE_PENALTY = 0.55
console.log('  模型'.padEnd(46) + '读取量'.padStart(9) + '单板解码'.padStart(11) + ' 判定')
console.log('  ' + '-'.repeat(90))
for (const c of CASES) {
  const isMoE = /MoE|A3B|A10B/.test(c.n)
  const tps = (realistic.单块双路 / c.readGB) * (isMoE ? CPU_MOE_PENALTY : 1)
  const verdict = tps >= 20 ? '✅ 可用' : tps >= 8 ? '⚠ 偏慢' : tps >= 2 ? '❌ 仅批处理' : '❌ 不可用'
  console.log('  ' + c.n.padEnd(46) + (c.readGB + 'GB').padStart(9) + (tps.toFixed(2) + ' tok/s').padStart(11) + ' ' + verdict)
}
console.log()
console.log(`  对照：你的 2080 Ti 跑 9B = 40.7 tok/s；跑 35B-A3B = 48.3 tok/s`)

console.log('\n' + '═'.repeat(94))
console.log('  四、预填充：CPU 上比解码更惨')
console.log('═'.repeat(94))
console.log(`
  预填充是计算密集型，不是带宽密集型。E5 v3 单核性能约等于 2026 年中端 CPU 的 1/4–1/5。
  老平台 2×12 核跑大 MoE 的预填充，乐观估计 ${'50'} tok/s，悲观 ${'15'} tok/s。

  那么：
    输入 8K   → ${(8192/50).toFixed(0)}–${(8192/15).toFixed(0)} 秒
    输入 32K  → ${(32768/50/60).toFixed(1)}–${(32768/15/60).toFixed(1)} 分钟
    输入 64K  → ${(65536/50/60).toFixed(1)}–${(65536/15/60).toFixed(1)} 分钟
    输入 128K → ${(131072/50/60).toFixed(0)}–${(131072/15/60).toFixed(0)} 分钟

  对比：你 2080 Ti 跑 64K 预填充 = 36.5 秒（实测）
        这里最乐观也要 ${(65536/50/60).toFixed(0)} 分钟，慢 ${Math.round(65536/50/36.5)} 倍
`)

console.log('═'.repeat(94))
console.log('  五、成本核算：便宜吗？')
console.log('═'.repeat(94))
const plan = {
  name: '洋垃圾 500G 方案',
  items: [
    ['2× 双路 X99 服务器主板（二手）', 1600],
    ['2× (E5 v3 ×2) 共 4 颗 CPU（二手）', 1200],
    ['16× 32GB DDR4 ECC RDIMM（二手）', 4800],
    ['机箱/电源（服务器电源）/散热/线材', 1500],
    ['存储（系统盘 + 模型盘）', 900],
  ],
  bwGBs: realistic.单块双路,
  powerW: 700,
}
const total = plan.items.reduce((s, [, p]) => s + p, 0)
console.log(`  ${plan.name}  合计 ¥${total.toLocaleString()}`)
for (const [n, p] of plan.items) console.log(`    ${n.padEnd(38)} ¥${String(p).padStart(6)}`)
console.log()
console.log('  对照方案：')
const ALT = [
  { n: '2080Ti 22G 魔改（单卡）', price: 4000, bw: 616, vram: 22, note: '64K ctx，35B-A3B@32K = 48 tok/s' },
  { n: '2× 3090 24G 二手', price: 11000, bw: 1872, vram: 48, note: '双卡可跑 70B 级' },
  { n: '洋垃圾 500G', price: total, bw: realistic.单块双路, vram: 500, note: '单板 250G，跨板受网络限制' },
]
console.log('  方案'.padEnd(28) + '价格'.padStart(9) + '带宽GB/s'.padStart(11) + '可装'.padStart(8) + '  说明')
console.log('  ' + '-'.repeat(88))
for (const a of ALT) {
  console.log('  ' + a.n.padEnd(28) + ('¥' + a.price).padStart(9) + String(a.bw).padStart(11) + (a.vram + 'G').padStart(8) + '  ' + a.note)
}
console.log()
console.log('  每千元买到的带宽（GB/s / 千元）：')
for (const a of ALT) {
  console.log(`    ${a.n.padEnd(28)} ${(a.bw / (a.price / 1000)).toFixed(3)}`)
}

console.log('\n' + '═'.repeat(94))
console.log('  六、结论')
console.log('═'.repeat(94))
console.log(`
  ✅ 他能做到的事：
     · 用约 1 万元装下 250–500GB 内存，这是全场最便宜的"容量/元"
     · 单板跑 ≤250GB 的模型（如 122B-A10B 68GB）完全可行
     · 24h 常驻、离线批处理、生成训练数据这类**不在乎延迟**的任务

  ❌ 他做不到的事：
     · "500G 塞一个大模型"——两块板之间只有网线，1GbE 下慢 ${Math.round(realistic.单块双路 / 0.125)} 倍
     · 交互式使用——稠密大模型 0.2 tok/s，8 秒一个字
     · 长上下文——64K 预填充要 20+ 分钟
     · 静音/省电——4 颗 E5 + 32 条内存，700W 常驻，风扇噪音是服务器级

  ⭐ 一句话评价：
     这是**"内存容量最优解"**，不是**"推理性能最优解"**。
     它适合"我要让一个 400GB 的模型跑起来，慢点无所谓"；
     不适合"我要用它写代码、对话、跑 Agent"。

     如果他真按这个配置买，最可能的实际用法是：
     跑 122B-A10B 这种"大但稀疏"的 MoE，
     而不是 DeepSeek V4.1 Flash 那种 400GB 的巨物。
`)
