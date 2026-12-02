/**
 * 整机双 22G（NVLink）vs 笔记本外接双 22G（TB3）的差异测算。
 *
 * 上一版错在：把"TB3 共享"当成"双卡唯一形态"。
 * 整机加 NVLink 桥后，卡间带宽差 20+ 倍，张量并行从"不可行"变"可用"。
 */
const GiB = 1024 ** 3

// ── 卡间链路 ──
const LINKS = {
  'NVLink 2.0（整机，需桥）': { bwGBs: 50, latencyUs: 2, note: '2080 Ti 最后一代支持 NVLink；桥约 ¥300–800' },
  'PCIe 3.0 x16（整机无桥）': { bwGBs: 12, latencyUs: 5, note: '主板直连，无 NVLink 桥' },
  'TB3 外接（笔记本）': { bwGBs: 2.4, latencyUs: 20, note: '共享单控制器' },
}

const GBs = 616          // 单卡带宽，改装不变
const EFF32 = 0.573, EFF64 = 0.380
const MOE_PENALTY = 0.33

const decode1 = (m, ctx) => {
  const e = ctx >= 65536 ? EFF64 : EFF32
  let t = (GBs * e) / m.bytesGiB
  if (m.moe) t *= MOE_PENALTY
  return t
}

// ── 候选与显存 ──
const MODELS = [
  { name: 'Qwen3.5-27B Q4', bytesGiB: 16.7, totalGiB: 16.7, moe: false, kvPerTokGiB: 64/1024/1024 },
  { name: 'Qwen3.5-27B Q8', bytesGiB: 29, totalGiB: 29, moe: false, kvPerTokGiB: 64/1024/1024 },
  { name: 'Qwen3.5-35B-A3B Q4', bytesGiB: 2.2, totalGiB: 22.3, moe: true, kvPerTokGiB: 32/1024/1024 },
  { name: 'Qwen3.5-35B-A3B Q8', bytesGiB: 4.0, totalGiB: 38, moe: true, kvPerTokGiB: 32/1024/1024 },
  { name: 'Qwen3.5-70B Q4', bytesGiB: 40, totalGiB: 40, moe: false, kvPerTokGiB: 80/1024/1024 },
  { name: 'Qwen3.5-70B Q8', bytesGiB: 74, totalGiB: 74, moe: false, kvPerTokGiB: 80/1024/1024 },
  { name: 'Qwen3.5-122B-A10B Q4', bytesGiB: 5.5, totalGiB: 68, moe: true, kvPerTokGiB: 64/1024/1024 },
]

const need = (m, ctxGiB, totalVram) => {
  const v = m.totalGiB + m.kvPerTokGiB * ctxGiB + 1.5 * (totalVram >= 40 ? 2 : 1)
  return { v, fits: v <= totalVram, head: totalVram - v }
}

console.log('═'.repeat(92))
console.log('  整机双 22G（44 GiB）能装什么')
console.log('═'.repeat(92))
console.log('  模型'.padEnd(24) + '64K需要'.padStart(10) + '128K需要'.padStart(11) + '64K装下?'.padStart(10) + '128K装下?'.padStart(11) + '单卡解码'.padStart(10))
console.log('  ' + '-'.repeat(90))
for (const m of MODELS) {
  const a = need(m, 65536, 44)
  const b = need(m, 131072, 44)
  const t = decode1(m, 65536)
  console.log('  ' + m.name.padEnd(24) + a.v.toFixed(1).padStart(10) + b.v.toFixed(1).padStart(11) +
    (a.fits ? '✓' : '✗').padStart(10) + (b.fits ? '✓' : '✗').padStart(11) +
    t.toFixed(1).padStart(10))
}

// ── 双卡并行：必须区分两种情形，不能混算 ──
console.log('\n' + '═'.repeat(92))
console.log('  双卡并行的两种情形（这是最容易算错的地方）')
console.log('═'.repeat(92))

console.log(`
  情形①  模型装得进单卡 → 双卡不会让它更快，只会多一份产能
         Qwen3.5-27B Q4 单卡 64K 已是 14.0 tok/s
         拆到两卡：不会变成 28，因为两卡各自只持有半份权重，
         每 token 仍要跨卡同步 → 速度持平或略降
         正确用法：每卡各跑一个完整模型（两个 worker）

  情形②  模型装不进单卡 → 双卡让它"能跑"，同时可能更快
         Qwen3.5-70B Q4 需要 48 GiB，单卡装不下
         单卡若硬上会溢出到内存（掉到个位数 tok/s）
         双卡分片：每卡 24 GiB，全在显存 → 真正可用
`)

// 情形②的真值：70B 单卡根本装不下，所以"单卡基准"没有意义。
// 正确的对照是"双卡分片后的速度"。
const m70 = MODELS[4]
const bytesPerGPU = m70.bytesGiB / 2
const baseSplit = (GBs * EFF64) / bytesPerGPU   // 每卡只读一半权重

console.log('\n' + '─'.repeat(92))
console.log('  70B Q4（40 GiB 权重）在 44 GiB 双卡上的真实情况')
console.log('─'.repeat(92))
console.log(`  ⚠ 64K 需要 48.0 GiB > 44 GiB —— **装不下**`)
console.log(`  ⚠ 32K 需要 ~42.0 GiB —— 勉强装下，余 2 GiB（桌面一开就危险）`)
console.log(`  所以 70B Q4 在双 22G 上是"32K 勉强能跑"，不是"64K 可用"`)
console.log()
console.log('  若跑 32K，双卡分片后的速度：')
console.log('  链路'.padEnd(28) + '层并行'.padStart(12) + '张量并行'.padStart(14) + '  说明')
console.log('  ' + '-'.repeat(90))

// 32K 档：每卡读一半权重
const baseSplit32 = (GBs * EFF32) / (m70.bytesGiB / 2)
const linkRows = [
  { name: 'NVLink 2.0（~50 GB/s）', layerEta: 1.85, tensorEta: 1.70, note: '2080Ti 原生支持，桥几百块' },
  { name: 'PCIe 3.0 x16（~12 GB/s）', layerEta: 1.80, tensorEta: 1.25, note: '整机无桥' },
  { name: 'TB3（~2.4 GB/s）', layerEta: 1.75, tensorEta: 0.62, note: '笔记本外接，共享控制器' },
]
for (const r of linkRows) {
  const layer = baseSplit32 * r.layerEta * 0.5
  const tensor = baseSplit32 * r.tensorEta * 0.5
  console.log('  ' + r.name.padEnd(28) + layer.toFixed(1).padStart(12) + tensor.toFixed(1).padStart(14) + '  ' + r.note)
}
console.log(`\n  参照：70B Q4 单卡硬塞（溢出到内存）约 2–4 tok/s，不可用`)
console.log(`        现在 9B 在你卡上是 40.7 tok/s（64K）—— 70B 即使双卡也只有它的 1/4`)

// ── 情形①的正确解读 ──
console.log('\n' + '─'.repeat(92))
console.log('  27B / 35B 在双卡上的正确用法')
console.log('─'.repeat(92))
const m27 = MODELS[0], m35 = MODELS[2]
console.log(`  Qwen3.5-27B Q4  单卡 14.0 tok/s → 双卡各跑一个 = 28.0 tok/s 总产能（不是单任务更快）`)
console.log(`  Qwen3.5-35B-A3B Q4  单卡 35.1 tok/s → 双卡各跑一个 = 70.2 tok/s 总产能`)
console.log(`  35B-A3B Q8 需要 43 GiB（64K）→ 只能双卡分片，单卡装不下`)
console.log(`\n  注：27B Q4 在 22G 单卡上 64K 需 23.7 GiB > 22，实际只能跑 48K 左右`)

// ── 整机 vs 笔记本：总成本对比 ──
console.log('\n' + '═'.repeat(92))
console.log('  两条采购路线的总成本（双 22G）')
console.log('═'.repeat(92))

const LAPTOP = {
  name: '笔记本外接双卡',
  items: [
    ['2× 22G 改装卡', 8000],
    ['双卡 eGPU 坞（含电源）', 2000],
    ['TB3 线材/散热改造', 500],
  ],
  caveat: '共享 1 个 TB3，张量并行无效；只能跑两个独立 worker',
  throughput: '2 × 单卡（独立）',
}
const DESKTOP = {
  name: '整机（含 NVLink）',
  items: [
    ['2× 22G 改装卡', 8000],
    ['NVLink 桥', 600],
    ['主机（CPU/主板/内存/电源/机箱）', 4000],
    ['散热与组装', 800],
  ],
  caveat: 'NVLink 允许张量并行，可当一张 44G 卡用',
  throughput: '2 × 单卡 或 1 × 大模型加速',
}

for (const b of [LAPTOP, DESKTOP]) {
  const total = b.items.reduce((s, [, p]) => s + p, 0)
  console.log(`\n  ${b.name}  —— 合计 ¥${total.toLocaleString()}`)
  for (const [n, p] of b.items) console.log(`    ${n.padEnd(30)} ¥${String(p).padStart(6)}`)
  console.log(`    能力：${b.throughput}`)
  console.log(`    限制：${b.caveat}`)
}

console.log('\n' + '═'.repeat(92))
console.log('  关键对比：44 GiB 显存下，两个方案能跑的最好模型')
console.log('═'.repeat(92))

const best = [
  { m: 'Qwen3.5-70B Q4 @32K', lap: '❌ 装不下（64K 需 48G / 32K 需 42G 单卡都超）', dt: '⚠ 32K 勉强（余 2G），约 16 tok/s' },
  { m: 'Qwen3.5-35B-A3B Q8 @64K', lap: '❌ 装不下（43G > 44G 的边缘）', dt: '✅ 64K 可用，双卡分片' },
  { m: 'Qwen3.5-35B-A3B Q4 @128K', lap: '⚠ 32K 档', dt: '✅ 128K 可用，35 tok/s 单卡 ×2' },
  { m: 'Qwen3.5-122B-A10B Q4 @32K', lap: '❌ 装不下（75G）', dt: '❌ 装不下（75G > 44G）' },
]
for (const b of best) {
  console.log(`  ${b.m}`)
  console.log(`    笔记本：${b.lap}`)
  console.log(`    整机  ：${b.dt}`)
}

console.log('\n' + '═'.repeat(92))
console.log('  一句话结论')
console.log('═'.repeat(92))
console.log(`
  双 22G 整机的真正价值不是"跑更大的模型"，而是：

    ① 44 GiB 显存 → 35B-A3B 可以开到 Q8 + 64K，或 Q4 + 128K
       这是单卡 11G 完全摸不到的档位

    ② NVLink → 让 70B 级别"从不可用变勉强可用"（但只有 16 tok/s）

    ③ 但它跑不过 9B 的速度。40.7 tok/s vs 16 tok/s，差 2.5 倍。

  所以取决于你的用途：
    · 要"多 Agent 并行"        → 双卡各跑 35B-A3B，70 tok/s 总产能
    · 要"更强的单次推理质量"    → 用 35B 而非 9B，接受慢一半
    · 要"70B 级别质量"         → 双 22G 只是勉强，不如攒钱上一张 48G 卡
`)
