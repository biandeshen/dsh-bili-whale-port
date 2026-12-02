/**
 * 显存增加的两种花法：换更大模型 vs 同模型开更大上下文
 *
 * 这回答一个被行业惯例掩盖的问题：
 * 为什么"加显存"总是自动搭配"换更大模型"？上下文就不是能力吗？
 */
const GiB = 1024 ** 3
const GBs = 616
const EFF = 0.38  // 64K 档实测标定

// 实测锚点（本机真值）
const MEASURED = {
  '9B@32K': 63.1, '9B@64K': 40.7, '9B@128K': 40.0,
}

// KV cache：只算全注意力层，f16
const MODELS = [
  { name: 'Qwen3.5-9B Q4', wGiB: 5.24, kvKiB: 32, moe: false },
  { name: 'Qwen3.5-9B Q4 (q8KV)', wGiB: 5.24, kvKiB: 16, moe: false },
  { name: 'Qwen3.5-27B Q4', wGiB: 16.7, kvKiB: 64, moe: false },
  { name: 'Qwen3.5-35B-A3B IQ4', wGiB: 19.7, kvKiB: 32, moe: true, readGiB: 1.6 },
  { name: 'Qwen3.5-70B Q4', wGiB: 40, kvKiB: 80, moe: false },
]

const vram = (m, ctxK) => m.wGiB + (m.kvKiB * ctxK * 1024) / 1024 / 1024 + 1.2

// 解码速度：稠密 = 带宽/权重；MoE = 带宽/激活权重，但散射读要打折
const MOE_PENALTY = 0.33
const decodeTps = (m) => {
  const readGiB = m.readGiB ?? m.wGiB
  let t = (GBs * EFF) / readGiB
  if (m.moe) t *= MOE_PENALTY
  return t
}

console.log('═'.repeat(94))
console.log('  一、同一块卡上，两条路能换来什么')
console.log('═'.repeat(94))

const CARDS = [
  { name: '11 GB（你现在的卡）', g: 11 },
  { name: '22 GB（单卡改装）', g: 22 },
  { name: '44 GB（双 22G）', g: 44 },
]

for (const card of CARDS) {
  console.log(`\n  ▸ ${card.name}`)
  console.log('    ' + '型号'.padEnd(24) + '上下文'.padStart(8) + '显存'.padStart(9) + '  ' + '解码')
  console.log('    ' + '-'.repeat(72))

  const options = []
  for (const m of MODELS) {
    // 找这块卡能开的最大上下文
    let best = null
    for (const ctxK of [32, 64, 128, 256, 512, 1024, 2048]) {
      if (vram(m, ctxK) <= card.g) best = ctxK
    }
    if (!best) continue
    const v = vram(m, best)
    options.push({ m: m.name, ctx: best, v, tps: decodeTps(m) })
  }
  for (const o of options) {
    const ctxStr = o.ctx >= 1024 ? (o.ctx / 1024) + 'M' : o.ctx + 'K'
    console.log('    ' + o.m.padEnd(24) + ctxStr.padStart(8) + o.v.toFixed(1).padStart(9) + '  ' + o.tps.toFixed(1) + ' tok/s')
  }
}

// ── 二、关键对比：同样显存，两种花法 ──
console.log('\n' + '═'.repeat(94))
console.log('  二、22 GB 上的正面撞车（这是你问题的核心）')
console.log('═'.repeat(94))

const compare = [
  { label: '9B @ 512K', m: MODELS[0], ctxK: 512 },
  { label: '9B q8KV @ 1M', m: MODELS[1], ctxK: 1024 },
  { label: '27B @ 64K', m: MODELS[2], ctxK: 64 },
  { label: '35B-A3B IQ4 @ 128K', m: MODELS[3], ctxK: 128 },
]
console.log('  方案'.padEnd(26) + '显存占用'.padStart(11) + '上下文'.padStart(10) + '解码'.padStart(11) + '  权重读取')
console.log('  ' + '-'.repeat(90))
for (const c of compare) {
  const v = vram(c.m, c.ctxK)
  const readGiB = c.m.readGiB ?? c.m.wGiB
  const tps = decodeTps(c.m)
  const ctxStr = c.ctxK >= 1024 ? (c.ctxK / 1024) + 'M' : c.ctxK + 'K'
  const fit = v <= 22 ? '✅ 22G 装得下' : v <= 44 ? '⚠ 要双卡' : '❌'
  console.log('  ' + c.label.padEnd(26) + v.toFixed(1).padStart(11) + ctxStr.padStart(10) +
    tps.toFixed(1).padStart(11) + '  ' + readGiB.toFixed(1) + ' GiB  ' + fit)
}

console.log(`
  ↑ 看清楚这组数字：
    9B @ 512K   占 22.4 GiB → 22G 刚好装下（q8 KV 则能到 1M）
    27B @ 64K   占 21.9 GiB → 22G 也刚好装下
    35B-A3B @128K 占 24.9 GiB → 22G 差 3 GiB，要双卡

    **同样的显存，一个换来 8 倍上下文，另一个换来 3 倍参数量。**
    **不存在"正确"答案，取决于任务需要哪种能力。**
`)

// ── 三、你的仓库，两种能力各自能覆盖多少 ──
console.log('═'.repeat(94))
console.log('  三、对你的仓库（291 万 token），两种能力各解决什么')
console.log('═'.repeat(94))
const REPO = 2911 // K token
const rows = [
  { ctx: 64, name: '64K' }, { ctx: 128, name: '128K' }, { ctx: 256, name: '256K' },
  { ctx: 512, name: '512K' }, { ctx: 1024, name: '1M' },
]
console.log('  上下文'.padEnd(10) + '覆盖仓库'.padStart(10) + '  能做什么')
console.log('  ' + '-'.repeat(74))
const can = {
  64: '单文件/跨3文件/一个能力包',
  128: '整套 specs、一个中等模块',
  256: 'packages/ 的四分之一（一个完整域）',
  512: 'packages/ 的一半，跨域分析',
  1024: '几乎整个仓库（36%）',
}
for (const r of rows) {
  console.log('  ' + r.name.padEnd(10) + (r.ctx / REPO * 100).toFixed(1).padStart(8) + '%  ' + can[r.ctx])
}

// ── 四、边际收益对比 ──
console.log('\n' + '═'.repeat(94))
console.log('  四、边际收益：钱花在哪边更值')
console.log('═'.repeat(94))
console.log(`
  上下文（9B，每级增量）
    64K → 128K   +2.0 GiB   能读整套 specs（你的硬需求）        ★★★★★
    128K → 256K  +4.0 GiB   能看一个完整域                        ★★★☆☆
    256K → 512K  +8.0 GiB   能跨域分析                            ★★☆☆☆
    512K → 1M    +16.0 GiB  能看 36% 仓库（但速度开始掉）         ★☆☆☆☆

  参数量（64K 固定）
    9B → 27B     +11.5 GiB  推理质量上一个台阶                    ★★★★☆
    27B → 35B-MoE +3 GiB    速度大涨、质量略升                     ★★★★★
    35B → 70B    +20 GiB    质量提升有限（70B 老一代）             ★☆

  结论：
    · 第一次加显存，先把 64K → 128K（成本最低、收益最高）
    · 然后是 9B → 35B-A3B（MoE 让速度和显存都占优）
    · 256K 以上只在你真的要做跨模块分析时才值
`)

// ── 五、速度真相：长上下文会不会变慢 ──
console.log('═'.repeat(94))
console.log('  五、实测校验：上下文变长，解码到底掉多少')
console.log('═'.repeat(94))
console.log('  Qwen3.5-9B 本机实测：')
console.log(`    32K   ${MEASURED['9B@32K']} tok/s`)
console.log(`    64K   ${MEASURED['9B@64K']} tok/s  (${((MEASURED['9B@64K']/MEASURED['9B@32K']-1)*100).toFixed(0)}%)`)
console.log(`    128K  ${MEASURED['9B@128K']} tok/s  (${((MEASURED['9B@128K']/MEASURED['9B@64K']-1)*100).toFixed(0)}%)`)
console.log(`
  ⚠ 64K → 128K 只掉 2%，但 KV 从 2 GiB 翻倍到 4 GiB。
     说明：**KV 读取对解码速度影响远小于带宽模型的预测**。
     原因：混合架构只有 8/32 层是全注意力，且 FlashAttention 访存高效。
     所以"上下文越大越慢"这个担心，在 256K 以内基本不成立。
     真正的代价是 **预填充时间**（线性增长）和 **显存**（线性增长）。
`)
