/**
 * 三个问题：
 *   ① 能力差距：慢但好用 vs 快但一般，怎么量化？
 *   ② 价格：¥8,770 还叫"洋垃圾"吗？
 *   ③ 加速卡：有没有别的路线？
 */
import { EVIDENCE } from './bms-core.mjs'

// ═══════════════════════════════════════════════════════════
// ① 能力差距
// ═══════════════════════════════════════════════════════════
console.log('═'.repeat(96))
console.log('  ① 能力差距：快 vs 好用，不是一道简单的选择题')
console.log('═'.repeat(96))
console.log(`
  你的直觉是对的：**"快"和"好用"是两个独立维度，不能互相折算**。

  但有个残酷的事实必须先说：
  **能力差距没有任何本机实测数据**。我们只测过 9B 和 12B。
  下面所有"强多少"都是**外部推断**，标注来源强度。
`)

const CAPABILITY = [
  {
    tier: '9B 级', models: 'Qwen3.5-9B', measured: true,
    refs: '本机实测：7/7 Agent、8/8 长上下文',
    coding: '单文件改 bug、写测试、跨 3-5 文件重构',
    cannot: '多模块架构设计、长链条推理、冷门知识',
  },
  {
    tier: '27B 稠密', models: 'Qwen3.5-27B', measured: false,
    refs: '无实测。社区口径：比 9B 强一档，但弱于同代 30B-A3B',
    coding: '同上 + 更少犯低级错误',
    cannot: '仍是"助手"级，不是"能独立完成项目"级',
  },
  {
    tier: '35B-A3B MoE', models: 'Qwen3.5/3.6-35B-A3B', measured: false,
    refs: '无实测。MoE 激活 3B，知识广度接近 35B',
    coding: '同上 + 知识覆盖更广（冷门库、API 细节）',
    cannot: '推理深度仍受激活参数量限制（3B 的算力）',
  },
  {
    tier: '122B-A10B MoE', models: 'Qwen3.5-122B-A10B', measured: false,
    refs: '无实测。DGX Spark 上 14 tok/s',
    coding: '可做多模块重构、较难的 bug 定位',
    cannot: '仍不是"能和云端旗舰比"的级别',
  },
  {
    tier: '552B-A16B MoE', models: 'DeepSeek V4.1 Flash', measured: false,
    refs: '无实测。官方宣称接近前沿模型（但那是完整精度+官方推理栈）',
    coding: '理论上可做复杂工程任务',
    cannot: 'GGUF 量化后能力未知；CPU 推理的速度让人无法迭代',
  },
]

console.log('  档位'.padEnd(18) + '实测?'.padStart(7) + '  能做的典型任务')
console.log('  ' + '-'.repeat(92))
for (const c of CAPABILITY) {
  console.log('  ' + c.tier.padEnd(18) + (c.measured ? '✅' : '❌').padStart(7) + '  ' + c.coding)
}
console.log()
console.log('  证据强度：')
for (const c of CAPABILITY) {
  console.log(`    ${c.tier.padEnd(18)} ${c.refs}`)
}

console.log('\n' + '─'.repeat(96))
console.log('  关键：能力差距的"临界点"在哪？')
console.log('─'.repeat(96))
console.log(`
  这是最该问的问题，但也是最没有数据的地方。

  已知的：
    · 9B 能过 7/7 个简单任务（本机实测）
    · 9B 过不了"多模块 Maven 工程改造"（未测，但推测失败）

  未知的：
    · 27B / 35B / 122B 在同批任务上的通过率
    · 从哪一档开始，"能独立完成一个真实功能开发"

  我上一轮说过：**这是整套评估最大的空白**。
  在补上之前，"多花钱买更强模型"这件事，**无法量化论证**。
`)

// ══════════════════════════════════════════════════════════
// ② 价格：还叫洋垃圾吗？
// ══════════════════════════════════════════════════════════
console.log('═'.repeat(96))
console.log('  ② 价格：你说得对，"洋垃圾"这个词用错了')
console.log('═'.repeat(96))
console.log(`
  "洋垃圾"的原始含义：欧美淘汰的服务器整机，按吨卖到国内，
  拆件后 CPU ¥50、内存 ¥30/条、主板 ¥100——**整套几百块**。

  而我们讨论的：
    · E5 v3 方案 ¥8,770
    · EPYC 7002 方案 ¥11,600
    · SPR 方案 ¥51,000

  **这里面只有 CPU（¥270）和主板（¥600-800）是"洋垃圾"。**
  真正的大头是：
`)

const COST_BREAK = [
  { item: 'CPU 双路 E5-2698B v3', price: 270, share: 'yes junk' },
  { item: '主板 X99 双路', price: 600, share: 'yes junk' },
  { item: '512GB DDR3 ECC', price: 4000, share: 'no — 受 AI 热潮涨价' },
  { item: '2× Tesla V100 16G', price: 2300, share: 'no — 二手但非淘汰垃圾' },
  { item: '电源/机箱/散热', price: 1200, share: 'no — 全新或半新' },
]
const total = COST_BREAK.reduce((s, c) => s + c.price, 0)
console.log('  项目'.padEnd(28) + '价格'.padStart(9) + '占比'.padStart(8) + '  性质')
console.log('  ' + '-'.repeat(88))
for (const c of COST_BREAK) {
  console.log('  ' + c.item.padEnd(28) + ('¥' + c.price).padStart(9) +
    ((c.price / total * 100).toFixed(0) + '%').padStart(8) + '  ' + c.share)
}
console.log('  ' + '-'.repeat(88))
console.log('  ' + '合计'.padEnd(28) + ('¥' + total).padStart(9))
console.log()
const junkOnly = 270 + 600
console.log(`  真正"洋垃圾"部分：¥${junkOnly}（${(junkOnly/total*100).toFixed(0)}%）`)
console.log(`  非垃圾部分：¥${total - junkOnly}（${((total-junkOnly)/total*100).toFixed(0)}%）`)
console.log()
console.log(`  ⚠ 更准确的说法：`)
console.log(`     · ¥8,770 是"二手大内存服务器方案"`)
console.log(`     · 不是"洋垃圾"——内存和 V100 都不能按废品价算`)
console.log(`     · 这个价格已经**接近二手工作站整机**了`)
console.log()
console.log(`  参照：一台二手 Dell R730（双 E5 v4 + 128G）约 ¥3,000-4,000`)
console.log(`        加内存到 512G 约 +¥4,000，加 2×V100 约 +¥2,300`)
console.log(`        → 整机约 ¥9,000-10,000，和我们自己拼装差不多`)

// ══════════════════════════════════════════════════════════
// ③ 加速卡
// ══════════════════════════════════════════════════════════
console.log('\n' + '═'.repeat(96))
console.log('  ③ 加速卡方案：有，但大多数不适合"通用本地推理"')
console.log('═'.repeat(96))
console.log(`
  先分类，因为"加速卡"这个词涵盖三种完全不同的东西：
`)

const ACCEL = [
  {
    cat: 'A. 老数据中心 GPU（二手）',
    items: [
      { n: 'Tesla P100 16G', price: 1300, bw: 732, vram: 16, note: '2016 Pascal，无 FP16 加速，CUDA 仍支持' },
      { n: 'Tesla P40 24G', price: 1600, bw: 346, vram: 24, note: '显存大但带宽低，慢' },
      { n: 'AMD MI50 32G', price: 1500, bw: 1024, vram: 32, note: 'ROCm 支持不稳，折腾' },
      { n: 'Tesla V100 16G', price: 1150, bw: 900, vram: 16, note: 'sm_70，CUDA13 最后支持' },
    ],
    verdict: '⚠ 便宜，但都有技术死胡同（架构老/驱动弃用/生态差）',
  },
  {
    cat: 'B. 现代消费卡（二手）',
    items: [
      { n: 'RTX 3090 24G', price: 5500, bw: 936, vram: 24, note: '★ Ampere，长期支持，实测 158 tok/s @7B' },
      { n: 'RTX 4090 24G', price: 11500, bw: 1008, vram: 24, note: '同上，更快一点' },
      { n: 'RTX 5090 32G', price: 16000, bw: 1792, vram: 32, note: '最新，显存最大' },
    ],
    verdict: '✅ 唯一"没有坑"的选择，但贵',
  },
  {
    cat: 'C. 专用推理加速器',
    items: [
      { n: 'Groq LPU', price: 0, bw: 0, vram: 0, note: '只租不卖，$0.59/M token（70B）' },
      { n: 'Cerebras WSE', price: 0, bw: 0, vram: 0, note: '同上，更大更快更贵' },
      { n: 'Hailo-10H', price: 500, bw: 0, vram: 0, note: '边缘推理，只能跑小模型' },
      { n: 'Intel Flex 170', price: 3000, bw: 0, vram: 16, note: '转码卡，LLM 支持差' },
    ],
    verdict: '❌ 个人买不到 / 不适合通用 LLM',
  },
]

for (const a of ACCEL) {
  console.log(`  ${a.cat}`)
  console.log('    ' + '型号'.padEnd(22) + '价格'.padStart(9) + '带宽'.padStart(9) + '显存'.padStart(7) + '  说明')
  console.log('    ' + '-'.repeat(84))
  for (const i of a.items) {
    console.log('    ' + i.n.padEnd(22) +
      (i.price ? ('¥' + i.price).padStart(9) : '只租'.padStart(9)) +
      (i.bw ? (i.bw + 'G').padStart(9) : '—'.padStart(9)) +
      (i.vram ? (i.vram + 'G').padStart(7) : '—'.padStart(7)) + '  ' + i.note)
  }
  console.log(`    → ${a.verdict}`)
  console.log()
}

// 单位带宽成本
console.log('─'.repeat(96))
console.log('  单位带宽成本（每千元买到多少 GB/s）—— 这是"加速"的真标尺')
console.log('─'.repeat(96))
const BW_COST = [
  { n: 'Tesla P100 16G', price: 1300, bw: 732 },
  { n: 'Tesla P40 24G', price: 1600, bw: 346 },
  { n: 'AMD MI50 32G', price: 1500, bw: 1024 },
  { n: 'Tesla V100 16G', price: 1150, bw: 900 },
  { n: 'RTX 3090 24G', price: 5500, bw: 936 },
  { n: 'RTX 5090 32G', price: 16000, bw: 1792 },
  { n: '你现有 2080Ti 11G', price: 0, bw: 616 },
]
BW_COST.sort((a, b) => (b.price ? b.bw / (b.price / 1000) : Infinity) - (a.price ? a.bw / (a.price / 1000) : Infinity))
console.log('  卡'.padEnd(22) + '价格'.padStart(9) + '带宽'.padStart(9) + 'GB/s 每千元'.padStart(14) + '  风险')
console.log('  ' + '-'.repeat(88))
for (const c of BW_COST) {
  const perK = c.price ? (c.bw / (c.price / 1000)) : Infinity
  const risk = c.n.includes('P100') ? 'Pascal，无 FP16' :
    c.n.includes('P40') ? '带宽低' :
    c.n.includes('MI50') ? 'ROCm 不稳' :
    c.n.includes('V100') ? 'sm_70，CUDA13 止步' :
    c.n.includes('3090') || c.n.includes('5090') ? '无' :
    c.n.includes('2080') ? '已有' : ''
  console.log('  ' + c.n.padEnd(22) + (c.price ? ('¥' + c.price) : '已有').padStart(9) +
    (c.bw + 'G').padStart(9) + (isFinite(perK) ? perK.toFixed(1) : '∞').padStart(14) + '  ' + risk)
}
console.log()
console.log(`  📌 纸面上 MI50(683)/P100(563)/V100(783) 的每千元带宽是 3090(170) 的 3-4 倍，`)
console.log(`     但**这个数字骗人**——它只反映"能读多快"，不反映"实际能跑多快"。真因：`)
console.log(`     · P100: Pascal 无 FP16/INT8 张量核，实际推理只有纸面带宽的 1/3`)
console.log(`     · MI50: ROCm 支持时好时坏，很多模型/框架跑不了，SSH 折腾时间成本极高`)
console.log(`     · V100: sm_70，CUDA 13 是最后一版支持，vLLM 已弃，llama.cpp 要自编译`)
console.log(`     3090 虽然每千元带宽最低，但**零技术债**，且实测 7B Q4 = 158 tok/s`)
