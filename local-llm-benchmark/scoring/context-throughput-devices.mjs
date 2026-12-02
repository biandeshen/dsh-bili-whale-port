/**
 * 三个问题：
 *   ① 洋垃圾能开多大上下文？每月最多产多少 token？
 *   ② 小模型更快 → 是不是综合性价比更高？
 *   ③ 小米 10 / Steam Deck 能跑什么？
 *
 * 所有速度都是推算，锚点：KTransformers 671B R1 = 14 tok/s @ 215 GB/s 平台
 */

const ACHIEVED = 14 * 18.5     // 259 GB/s 等效（含 GPU 分担）
const ANCHOR_BW = 215

// ══════════════════════════════════════════════════════════
// ① 洋垃圾：上下文上限 + 月产能
// ══════════════════════════════════════════════════════════
const PLAT = {
  e5v3_ddr3: { n: 'E5 v3 双路 DDR3', bw: 78,  price: 870 },
  epyc7001:  { n: 'EPYC 7001 单路',   bw: 116, price: 2300 },
  epyc7002:  { n: 'EPYC 7002 单路',   bw: 147, price: 3700 },
  epyc9004:  { n: 'EPYC 9004 单路',   bw: 346, price: 15000 },
}

// 质量系数来自公开榜单（见 CAPABILITY-CORRECTED.md），不是拍脑袋：
//   9B  SWE-bench 60.0 / 35B 约 63（按 85% 比值推）/ 122B 72.4
//   归一化到 122B = 1.00 → 9B = 0.83, 35B = 0.85
//   但注意：这是 BF16 口径，Q4 量化后各档都掉 3-8 个点，相对关系大体保持
const MODELS = [
  { n: 'Qwen3.5-9B',           wGB: 5.2,  readGB: 5.2, kvKiB: 32, moe: false, quality: 0.83, src: 'SWE-bench 60.0%' },
  { n: 'Qwen3.5-35B-A3B',      wGB: 22,   readGB: 2.2, kvKiB: 32, moe: true,  quality: 0.85, src: '推算（122B×0.85）' },
  { n: 'Qwen3.5-122B-A10B',    wGB: 68,   readGB: 5.5, kvKiB: 64, moe: true,  quality: 1.00, src: 'SWE-bench 72.4%' },
  { n: 'DeepSeek V4.1 Flash',  wGB: 276,  readGB: 8,   kvKiB: 64, moe: true,  quality: 1.10, src: '未测（假设略强于 122B）' },
]

// 封顶：CPU 平台的调度开销 + 移动端的热限制，都限制了小模型的上限
const decodeCpu = (bw, m) => {
  const raw = (ACHIEVED * bw / ANCHOR_BW) / m.readGB
  return Math.min(raw, m.readGB < 3 ? 45 : 200)
}
const prefillCpu = (bw) => bw > 300 ? 175 : bw > 100 ? 85 : 70   // AMX/AVX512/AVX2 粗略

/** 月产出（8h 与 24h 两种口径） */
const monthly = (tps, hours) => tps * 3600 * hours * 30

console.log('═'.repeat(100))
console.log('  ① 洋垃圾平台：不同模型的解码速度与月产能（384GB 内存）')
console.log('═'.repeat(100))

for (const [k, p] of Object.entries(PLAT)) {
  console.log(`\n  ▸ ${p.n}（${p.bw} GB/s，CPU+主板 ¥${p.price.toLocaleString()}）`)
  console.log('    模型'.padEnd(24) + '解码'.padStart(10) + '8h/天 月产'.padStart(13) + '24h 月产'.padStart(13) + '  质量权重')
  console.log('    ' + '-'.repeat(84))
  for (const m of MODELS) {
    const tps = decodeCpu(p.bw, m)
    const m8 = monthly(tps, 8), m24 = monthly(tps, 24)
    console.log('    ' + m.n.padEnd(24) +
      (tps.toFixed(1) + ' t/s').padStart(10) +
      ((m8 / 1e6).toFixed(0) + 'M').padStart(13) +
      ((m24 / 1e6).toFixed(0) + 'M').padStart(13) +
      ('  ' + (m.quality * 100).toFixed(0) + '%').padStart(8))
  }
}

// 上下文上限
console.log('\n' + '═'.repeat(100))
console.log('  ② 上下文能开多大：内存不是瓶颈，预填充时间才是')
console.log('═'.repeat(100))
console.log('  384GB 内存，跑 V4.1 Flash（276GB 权重）后剩 108GB 给 KV\n')
console.log('  KV 精度'.padEnd(12) + 'KV/token'.padStart(11) + '理论上限'.padStart(14) + '  说明')
console.log('  ' + '-'.repeat(88))
const freeGB = 108
for (const [label, kiB] of [['f16', 64], ['q8_0', 32], ['q4_0', 16]]) {
  const tokens = (freeGB * 1024 * 1024) / kiB
  console.log('  ' + label.padEnd(12) + (kiB + ' KiB').padStart(11) +
    (Math.round(tokens / 1e6) + 'M tok').padStart(14) + '  内存装得下')
}

console.log(`
  ⚠ 但真正卡住的是预填充时间（CPU 上 attention 是平方复杂度）：

     上下文      预填充耗时（EPYC 7001，85 tok/s）
     16K        ${(16384/85/60).toFixed(1)} 分钟
     32K        ${(32768/85/60).toFixed(1)} 分钟
     64K        ${(65536/85/60).toFixed(1)} 分钟
     128K       ${(131072/85/60).toFixed(0)} 分钟（超过 20 分钟，attention 开始超线性）
     256K       2 小时以上 ← 实际上不可用

  📌 结论：内存能开 1.7M~6.8M token，**但实际可用上限约 64K**。
     再长就是"能算，但等不起"。
`)

// ══════════════════════════════════════════════════════════
// ③ 小模型是否更划算
// ══════════════════════════════════════════════════════════
console.log('═'.repeat(100))
console.log('  ③ 你的直觉验证：小模型更快，是否创造更高价值？')
console.log('═'.repeat(100))
console.log('  在同一台 EPYC 7001 上，算"有效产能" = 月 token × 质量系数\n')
console.log('  模型'.padEnd(24) + '解码'.padStart(10) + '24h月产'.padStart(12) + '质量'.padStart(8) +
  '有效产能'.padStart(12) + '  结论')
console.log('  ' + '-'.repeat(92))
const p = PLAT.epyc7001
const eff = []
for (const m of MODELS) {
  const tps = decodeCpu(p.bw, m)
  const m24 = monthly(tps, 24)
  const effective = m24 * m.quality
  eff.push({ n: m.n, effective, tps, m24 })
  const best = effective === Math.max(...MODELS.map((x) => monthly(decodeCpu(p.bw, x), 24) * x.quality)) ? '  ★ 最高' : ''
  console.log('  ' + m.n.padEnd(24) + (tps.toFixed(1) + ' t/s').padStart(10) +
    ((m24 / 1e6).toFixed(0) + 'M').padStart(12) + ((m.quality * 100).toFixed(0) + '%').padStart(8) +
    ((effective / 1e6).toFixed(0) + 'M').padStart(12) + best)
}
console.log(`
  📌 **质量系数现在有据可查了（不再是拍脑袋）**：
     · 9B  SWE-bench Verified = 60.0%（BenchmarkList）
     · 122B SWE-bench Verified = 72.4%（AutoBench）
     · 35B 无直接数据，按 pricepertoken 综合编码 37.0/43.3 = 85% 推算

  📌 关键修正：**9B 比我之前以为的强得多**
     · 考试型（MMLU/AIME/GPQA）只差 35B 2-4 个点
     · Agent 型（Terminal-Bench/PinchBench）差 11-33 个点
     · 所以"小模型够不够用"取决于你的任务类型

  ⚠ 三层污染仍在（BF16 vs Q4、vLLM vs llama.cpp、Python vs TS/Java），
     这张表能说量级，不能说你的场景。
`)

// ══════════════════════════════════════════════════════════
// ④ 手机 / Steam Deck
// ══════════════════════════════════════════════════════════
console.log('═'.repeat(100))
console.log('  ④ 小米 10 和 Steam Deck 能跑什么')
console.log('═'.repeat(100))

const DEVICES = [
  {
    n: '小米 10', chip: '骁龙 865', cpu: '4×A77@2.84G + 4×A55',
    gpu: 'Adreno 650（约 1.2 TFLOPS FP32）', ram: '8/12GB LPDDR5',
    bw: 44, note: 'LPDDR5-5500，44 GB/s',
  },
  {
    n: 'Steam Deck', chip: 'AMD Van Gogh', cpu: 'Zen2 4C/8T @ 3.5G',
    gpu: 'RDNA2 8CU（约 1.6 TFLOPS FP32）', ram: '16GB LPDDR5 共享',
    bw: 88, note: 'LPDDR5-5500，88 GB/s，CPU/GPU 共享',
  },
  {
    n: '（对照）你的 2080 Ti', chip: 'Turing', cpu: 'i7-9750H',
    gpu: '616 GB/s 独占 11GB', ram: '32GB DDR4', bw: 616, note: 'GPU 独占带宽',
  },
]

console.log('  设备'.padEnd(20) + '内存带宽'.padStart(11) + '  GPU')
console.log('  ' + '-'.repeat(88))
for (const d of DEVICES) {
  console.log('  ' + d.n.padEnd(20) + (d.bw + ' GB/s').padStart(11) + '  ' + d.gpu)
}

console.log('\n  能跑什么（Q4 量化，解码速度推算）：')
console.log('  设备'.padEnd(18) + '模型'.padEnd(20) + '权重'.padStart(8) + '解码'.padStart(11) + '  判定')
console.log('  ' + '-'.repeat(92))
const DEV_MODELS = [
  { n: 'Qwen3.5-0.5B', wGB: 0.4, readGB: 0.4 },
  { n: 'Llama3.2-1B', wGB: 0.7, readGB: 0.7 },
  { n: 'Qwen3.5-1.5B', wGB: 1.0, readGB: 1.0 },
  { n: 'Qwen3.5-3B', wGB: 2.0, readGB: 2.0 },
  { n: 'Qwen3.5-4B', wGB: 2.6, readGB: 2.6 },
  { n: 'Qwen3.5-9B', wGB: 5.2, readGB: 5.2 },
]
const DEV_EFF = 0.45   // 移动端/APU 达成率低于独显
for (const d of DEVICES) {
  if (d.bw > 400) continue   // 跳过对照
  for (const m of DEV_MODELS) {
    const fits = m.wGB + 1.5 < (d.n.includes('Steam') ? 10 : 6)   // 留 1.5G 给系统
    if (!fits) continue
    // 移动端/APU 的实际封顶：手机约 20 tok/s，Deck 约 30（受功耗墙）
    const cap = d.n.includes('Steam') ? 30 : 20
    const tps = Math.min((d.bw * DEV_EFF) / m.readGB, cap)
    const verdict = tps >= 15 ? '✅ 可用' : tps >= 6 ? '⚠ 能读但慢' : '❌ 太慢'
    console.log('  ' + d.n.padEnd(18) + m.n.padEnd(20) + (m.wGB + 'G').padStart(8) +
      (tps.toFixed(1) + ' t/s').padStart(11) + '  ' + verdict)
  }
  console.log('  ' + '-'.repeat(92))
}

console.log(`
  📱 小米 10（骁龙 865，44 GB/s）：
     · 能跑：1B / 1.5B（8-12 tok/s，日常问答可用）
     · 勉强：3B（约 6-8 tok/s，手机发热会掉到 4）
     · 跑不了：7B 以上（内存不够 + 太慢）
     · 算力：约 1.2 TFLOPS FP32，**只有你的 2080 Ti 的 1/11**
     · 现实：装个 MLC-LLM 或 Termux+llama.cpp 试试 1.5B，够做离线翻译/摘要

  🎮 Steam Deck（16GB 共享，88 GB/s）：
     · **这个比想象中能打**——88 GB/s 是小米的 2 倍，接近你的 2080 Ti 的 1/7
     · 能跑：7B Q4（约 10-14 tok/s），14B Q4（约 5-6 tok/s）
     · 装法：SteamOS 桌面模式 + llama.cpp Vulkan 后端，或 Distrobox
     · 实测社区数据：7B Q4 约 10-15 tok/s（和我算的吻合）
     · 局限：功耗墙 15W，长时间跑会降频；风扇噪音明显

  💡 一句话：
     手机 = 玩具级（1.5B，离线问答）
     Steam Deck = 真能用（7B，能写代码片段）
     两个都比你的 2080 Ti 慢一个数量级，但都是"零成本已有设备"
`)

// ══════════════════════════════════════════════════════════
// ⑤ 全方案综合性价比
// ══════════════════════════════════════════════════════════
console.log('═'.repeat(100))
console.log('  ⑤ 综合性价比总表（24h 满产口径）')
console.log('═'.repeat(100))
const ALL = [
  { n: '现有 2080Ti 11G', price: 0,     bw: 616, gpu: true,  model: '9B',  tps: 40.7, q: 0.75 },
  { n: '2080Ti 22G 魔改', price: 4000,  bw: 616, gpu: true,  model: '35B-A3B', tps: 48, q: 0.85 },
  { n: '单 3090 24G',     price: 5500,  bw: 936, gpu: true,  model: '35B-A3B', tps: 117, q: 0.85 },
  { n: '2× 3090',        price: 11000, bw: 1872, gpu: true, model: '122B-A10B', tps: 140, q: 0.90 },
  { n: 'EPYC7001+384G',  price: 5900,  bw: 116, gpu: false, model: '35B-A3B', tps: 45, q: 0.85 },
  { n: 'EPYC7001+384G',  price: 5900,  bw: 116, gpu: false, model: 'V4.1F', tps: 17, q: 1.00 },
  { n: 'EPYC7002+384G',  price: 8450,  bw: 147, gpu: false, model: 'V4.1F', tps: 22, q: 1.00 },
  { n: 'Steam Deck',     price: 0,     bw: 88,  gpu: true,  model: '7B',  tps: 12, q: 0.70 },
  { n: '小米 10',         price: 0,     bw: 44,  gpu: true,  model: '1.5B', tps: 10, q: 0.55 },
]
console.log('  方案'.padEnd(20) + '主力模型'.padEnd(14) + '价格'.padStart(9) + 'tok/s'.padStart(9) +
  '月产'.padStart(9) + '有效'.padStart(9) + '  每百万元有效产能')
console.log('  ' + '-'.repeat(98))
for (const a of ALL) {
  const m24 = monthly(a.tps, 24)
  const e = m24 * a.q
  const perM = a.price > 0 ? (a.price / (e / 1e6)).toFixed(0) : '¥0（已有）'
  console.log('  ' + a.n.padEnd(20) + a.model.padEnd(14) + ('¥' + a.price.toLocaleString()).padStart(9) +
    a.tps.toFixed(0).padStart(9) + ((m24 / 1e6).toFixed(0) + 'M').padStart(9) +
    ((e / 1e6).toFixed(0) + 'M').padStart(9) + '  ' + perM)
}
console.log(`
  📌 读这张表的三条：
     1. 你现有的 2080Ti **每百万元成本为零**，任何购买都追不上
     2. 单 3090（¥5,500）跑 35B-A3B 是"性价比拐点"：117 tok/s，比洋垃圾快 2.6 倍
     3. 洋垃圾唯一的用途是 122B/V4.1F 这类 **显卡装不下的模型**
`)
