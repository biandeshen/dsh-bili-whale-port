/**
 * 2080 Ti 11G / 22G / 双 22G 在 LLM 推理上的实际能力测算。
 *
 * 前提（必须先确认，否则全是空谈）：
 *   1. 22GB 是显存颗粒改装，**核心与位宽不变** → 带宽仍是 616 GB/s
 *   2. 笔记本只有 1 个 TB3 控制器 → PCIe 上行是 x4 3.0 ≈ 3.94 GB/s 理论
 *   3. TB3 隧道实际吞吐通常只有理论值的 55–70%
 *
 * 所以三者的差别**完全不在算力**，只在"装得下什么"和"卡间怎么通信"。
 */

const GBs_2080Ti = 616        // 单卡带宽，改装不改这个
const TB3_THEORETICAL = 3.94  // GB/s, PCIe 3.0 x4
const TB3_ACTUAL = 2.4        // GB/s, 实测通常落在这个区间中位

// 解码利用率（本机实测标定，见 cost-per-token.mjs）
const EFF = { ctx32: 0.573, ctx64: 0.380, ctx128: 0.372 }
const MOE_PENALTY = 0.33      // 专家路由散射读，带宽利用率打折

const GiB = 1024 ** 3
const toGiB = (x) => x * GiB

// 候选模型（bytes = 每生成一个 token 要读的权重 GiB）
const MODELS = [
  { name: 'Qwen3.5-9B Q4', params: 9, bytesGiB: 5.24, moe: false },
  { name: 'Gemma4-12B QAT', params: 12, bytesGiB: 6.50, moe: false },
  { name: 'Qwen3.5-27B Q4', params: 27, bytesGiB: 16.7, moe: false },
  { name: 'Qwen3.5-27B Q5', params: 27, bytesGiB: 19.5, moe: false },
  { name: 'Qwen3.5-35B-A3B IQ4', params: 35, bytesGiB: 1.6, moe: true, totalGiB: 19.7 },
  { name: 'Qwen3.5-35B-A3B Q4', params: 35, bytesGiB: 2.2, moe: true, totalGiB: 22.3 },
  { name: 'Qwen3.6-35B-A3B Q4', params: 35, bytesGiB: 2.2, moe: true, totalGiB: 20.76 },
  { name: 'Qwen3.5-70B Q4', params: 70, bytesGiB: 40, moe: false, totalGiB: 40 },
  { name: 'Llama3.3-70B Q4', params: 70, bytesGiB: 40, moe: false, totalGiB: 40 },
  { name: 'Qwen3.5-122B-A10B Q4', params: 122, bytesGiB: 5.5, moe: true, totalGiB: 68 },
]

console.log('═'.repeat(88))
console.log('  前提核对')
console.log('═'.repeat(88))
console.log(`  单卡带宽           ${GBs_2080Ti} GB/s（改装不改核心与位宽）`)
console.log(`  TB3 物理上行       PCIe 3.0 x4 = ${TB3_THEORETICAL} GB/s 理论`)
console.log(`  TB3 实际吞吐       ≈ ${TB3_ACTUAL} GB/s（隧道开销后）`)
console.log(`  对比 NVLink 3      ≈ 600 GB/s（差 ${Math.round(600 / TB3_ACTUAL)} 倍）`)
console.log(`  对比 PCIe 4.0 x16  ≈ 32 GB/s（差 ${Math.round(32 / TB3_ACTUAL)} 倍）`)
console.log()
console.log(`  ⚠ 关键：笔记本只有 1 个 TB3 控制器。两张卡若都走它，`)
console.log(`     PCIe 上行是共享的，不是各拿 x4。`)

// ── 单卡解码速度 ──
function decodeTps(model, ctx) {
  const eff = EFF[ctx]
  let tps = (GBs_2080Ti * eff) / model.bytesGiB
  if (model.moe) tps *= MOE_PENALTY
  return tps
}

// ── 单卡能装下吗（含 KV 与缓冲）──
function fits(model, vramGiB, ctxLen) {
  const kvPerTokGiB = { 9: 32 / 1024 / 1024, 12: 16 / 1024 / 1024, 27: 64 / 1024 / 1024,
    35: 32 / 1024 / 1024, 70: 80 / 1024 / 1024, 122: 64 / 1024 / 1024 }[model.params] ?? 0.05
  const need = (model.totalGiB ?? model.bytesGiB) + kvPerTokGiB * ctxLen + 1.2
  return { fits: need <= vramGiB, need, headroom: vramGiB - need }
}

for (const hw of [{ label: '单卡 11GB', vram: 11, bw: GBs_2080Ti }, { label: '单卡 22GB', vram: 22, bw: GBs_2080Ti }]) {
  console.log('\n' + '═'.repeat(88))
  console.log(`  ${hw.label}  ·  ${hw.bw} GB/s  ·  ${hw.vram} GiB 显存`)
  console.log('═'.repeat(88))
  console.log('  模型'.padEnd(26) + '64K显存需求'.padStart(12) + '装得下?'.padStart(9) + '32K解码'.padStart(10) + '64K解码'.padStart(10))
  console.log('  ' + '-'.repeat(86))
  for (const m of MODELS) {
    const f = fits(m, hw.vram, 65536)
    const t32 = decodeTps(m, 'ctx32')
    const t64 = decodeTps(m, 'ctx64')
    const mark = f.fits ? '✓' : '✗'
    const need = f.need.toFixed(1)
    console.log(
      '  ' + m.name.padEnd(26) +
      need.padStart(12) +
      (mark + (f.fits ? ` 余${f.headroom.toFixed(1)}` : '')).padStart(9) +
      (f.fits ? t32.toFixed(1) : '—').padStart(10) +
      (f.fits ? t64.toFixed(1) : '—').padStart(10)
    )
  }
}

// ── 双卡三条技术路线 ──
console.log('\n' + '═'.repeat(88))
console.log('  双 22G：三条技术路线，命运完全不同')
console.log('═'.repeat(88))

console.log(`
  ┌─ 路线 A：两个独立 worker（互不通信）──────────────────────────┐
  │ 卡1 跑模型 X，卡2 跑模型 Y。两张卡之间只走结果，不走张量。      │
  │ 有效带宽：各自 ${GBs_2080Ti} GB/s 满速                            │
  │ 代价：模型加载要走共享 TB3，但只在启动时发生一次                │
  │ 结论：✅ 可行。吞吐约等于两张单卡之和                           │
  └────────────────────────────────────────────────────────────────┘
`)

console.log(`  ┌─ 路线 B：层分割 / 流水线并行（pipeline parallel）────────────┐`)
console.log(`  │ 模型按层切开，卡1 算前 N 层，激活值经 TB3 传给卡2 算后一半。   │`)
const activationMB = 4.5 // 单次激活值量级（seq=1, hidden~4k, f16）
console.log(`  │ 每生成 1 token 要过 1 次跨卡传输：激活值约 ${activationMB} MB         │`)
const perTokenMs = (activationMB / 1024 / TB3_ACTUAL) * 1000
console.log(`  │ 传输耗时 = ${activationMB}MB ÷ ${TB3_ACTUAL}GB/s ≈ ${perTokenMs.toFixed(1)} ms/token            │`)
const baseTps = decodeTps({ params: 70, bytesGiB: 40, moe: false }, 'ctx32')
const baseMs = 1000 / baseTps
console.log(`  │ 对照：70B Q4 单卡本来 ${baseMs.toFixed(1)} ms/token                     │`)
console.log(`  │ 延迟增加 ${((perTokenMs / baseMs) * 100).toFixed(0)}% —— 从 ${baseTps.toFixed(1)} tok/s 掉到 ${(1000 / (baseMs + perTokenMs)).toFixed(1)} tok/s  │`)
console.log(`  │ 结论：⚠ 能跑，但**比单卡跑小模型还慢**，只有"非要跑 40GB 以上模型"才用 │`)
console.log(`  └────────────────────────────────────────────────────────────────┘`)
console.log()

console.log(`  ┌─ 路线 C：张量并行（tensor parallel）———————————————┐`)
const layers = 80
console.log(`  │ 每层都要 all-reduce，70B 约 ${layers} 层 → 每 token ${layers}+ 次同步    │`)
console.log(`  │ TB3 带宽 ${TB3_ACTUAL} GB/s vs NVLink 600 GB/s = 差 ${Math.round(600 / TB3_ACTUAL)} 倍  │`)
console.log(`  │ 结论：❌ 不可行。每 token 同步开销会把速度打到个位数 tok/s     │`)
console.log(`  └────────────────────────────────────────────────────────────────┘`)

// ── 加载时间 ──
console.log('\n' + '═'.repeat(88))
console.log('  模型加载时间（双卡时都走同一条 TB3）')
console.log('═'.repeat(88))
for (const size of [5.24, 19.7, 22.3, 40, 68]) {
  const sec = (size * 1024) / (TB3_ACTUAL * 1024)
  console.log(`  ${String(size).padStart(5)} GiB 权重 → ${sec.toFixed(0).padStart(4)} 秒（${TB3_ACTUAL} GB/s）${size > 30 ? '  ← 双卡才能装' : ''}`)
}
console.log(`  注：M: 盘若是 USB 或低速盘，实际会受盘速限制，可能更慢。`)

// ── 性价比 ──
console.log('\n' + '═'.repeat(88))
console.log('  性价比（三年摊销，按 40% 利用率；**只统计该卡装得下的组合**）')
console.log('═'.repeat(88))
const H = 3600, DUTY = 0.40, MONTH_H = 720, ELEC = 0.6, W = 400
const scenarios = [
  { label: '单 22G · 27B Q4 @64K', price: 4000, ctxLen: 65536, model: { params: 27, bytesGiB: 16.7, moe: false, totalGiB: 16.7 }, gpus: 1 },
  { label: '单 22G · 35B-A3B IQ4 @32K', price: 4000, ctxLen: 32768, model: { params: 35, bytesGiB: 1.6, moe: true, totalGiB: 19.7 }, gpus: 1 },
  { label: '双 22G · 两个 27B Q4 @64K', price: 8000, ctxLen: 65536, model: { params: 27, bytesGiB: 16.7, moe: false, totalGiB: 16.7 }, gpus: 2 },
  { label: '双 22G · 两个 35B-A3B @32K', price: 8000, ctxLen: 32768, model: { params: 35, bytesGiB: 1.6, moe: true, totalGiB: 19.7 }, gpus: 2 },
  { label: '双 22G · 流水线 70B Q4', price: 8000, ctxLen: 32768, model: { params: 70, bytesGiB: 40, moe: false, totalGiB: 40 }, gpus: 2, pipeline: true },
]
console.log('  方案'.padEnd(30) + 'tok/s'.padStart(8) + '有效tok/月'.padStart(12) + '¥/百万'.padStart(10) + '  前提')
console.log('  ' + '-'.repeat(86))
for (const s of scenarios) {
  let tps = decodeTps(s.model, s.ctxLen >= 65536 ? 'ctx64' : 'ctx32')
  if (s.pipeline) tps = 1000 / (1000 / tps + perTokenMs)
  const total = tps * s.gpus
  const monthly = total * H * MONTH_H * DUTY
  const cost = s.price / 36 + (W * s.gpus / 1000) * MONTH_H * DUTY * ELEC
  const perM = cost / (monthly / 1e6)
  const caveat = s.pipeline ? '跨卡传输' : (s.ctxLen >= 65536 ? '余量紧' : '32K 档')
  console.log('  ' + s.label.padEnd(30) + total.toFixed(1).padStart(8) +
    (monthly / 1e6).toFixed(0).padStart(10) + 'M' + ('¥' + perM.toFixed(2)).padStart(10) + '  ' + caveat)
}
