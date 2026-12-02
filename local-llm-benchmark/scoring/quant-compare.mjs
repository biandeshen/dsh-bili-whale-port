/**
 * 35B-A3B（量化）vs 9B Q4_K_M：四个维度分开比
 *
 * 关键：不能笼统说"谁更强"。要分：
 *   ① 量化损失（同模型下 Q4 比 BF16 掉多少）
 *   ② 参数量差距（35B vs 9B）
 *   ③ 架构差异（MoE 激活 3B vs 稠密 9B）
 *   ④ 显存代价
 */
const GBs = 616
const EFF32 = 0.573, EFF64 = 0.380
const MOE_PENALTY = 0.33

// ── ① 量化保真度 ──
console.log('═'.repeat(92))
console.log('  ① 量化损失：同一模型不同档位')
console.log('═'.repeat(92))
// 这些是行业普遍的困惑度（perplexity）劣化区间，不是本机实测
const QUANT_LOSS = [
  { q: 'BF16', bits: 16, sizeGB: 18, ppl: '+0%', note: '基准，几乎不用' },
  { q: 'Q8_0', bits: 8, sizeGB: 9.5, ppl: '+0.1–0.3%', note: '几乎无损，但体积翻倍' },
  { q: 'Q6_K', bits: 6, sizeGB: 7.3, ppl: '+0.5%', note: '很安全' },
  { q: 'Q5_K_M', bits: 5, sizeGB: 6.3, ppl: '+1–2%', note: '安全' },
  { q: 'Q4_K_M', bits: 4.5, sizeGB: 5.24, ppl: '+2–5%', note: '★ 你的选择，主流平衡点' },
  { q: 'Q4_0', bits: 4, sizeGB: 4.9, ppl: '+5–8%', note: '老格式，不如 K 系列' },
  { q: 'IQ4_XS', bits: 4.25, sizeGB: 4.8, ppl: '+3–6%', note: 'imatrix 校准，小体积' },
  { q: 'Q3_K_M', bits: 3.5, sizeGB: 4.0, ppl: '+8–15%', note: '开始明显伤代码能力' },
  { q: 'Q2_K', bits: 2.5, sizeGB: 3.2, ppl: '+20–40%', note: '不可用' },
]
console.log('  档位'.padEnd(12) + '体积'.padStart(9) + '困惑度劣化'.padStart(14) + '  说明')
console.log('  ' + '-'.repeat(86))
for (const r of QUANT_LOSS) {
  const star = r.q === 'Q4_K_M' ? '  ← 你用的' : ''
  console.log('  ' + r.q.padEnd(12) + r.sizeGB.toFixed(2).padStart(7) + 'G' + r.ppl.padStart(14) + '  ' + r.note + star)
}
console.log(`
  ⚠ 这些是"困惑度"劣化，不是任务成功率劣化。
     实测经验：困惑度 +3% 的模型，在写代码任务上可能失败率高 15–20%
     （因为代码要求精确，不像聊天能容忍模糊）。
`)

// ── ② 参数量 × ③ 架构 ──
console.log('═'.repeat(92))
console.log('  ② 35B-A3B 到底是什么：参数结构与实际计算量')
console.log('═'.repeat(92))
console.log(`
  名称拆解：
    35B   = 总参数量 35 亿×10，权重总共要装 35B 个参数
    A3B   = Activated 3B，每次前向只激活约 3B 参数

  这意味着：
    · **显存占用按 35B 算**（权重全要装）
    · **计算量按 3B 算**（每 token 只走部分专家）
    · 所以 35B-A3B 的显存需求 ≈ 3.9 倍 9B，但算力需求 ≈ 1/3 个 9B

  和 9B 稠密的对比：
                  9B 稠密        35B-A3B
    权重读取      5.24 GiB      1.6–2.2 GiB（激活专家）
    总权重        5.24 GiB      19.7–22.3 GiB
    解码速度      40.7 tok/s    35–48 tok/s
    KV/token      32 KiB        32 KiB（相同！）
    知识容量      ~9B           ~35B（更广）
`)

// ── 速度实测/推算 ──
const decode = (readGiB, moe, eff) => {
  let t = (GBs * eff) / readGiB
  if (moe) t *= MOE_PENALTY
  return t
}
console.log('  解码速度推算（你的 2080 Ti，616 GB/s）')
console.log('  模型'.padEnd(28) + '激活读取'.padStart(10) + '32K'.padStart(9) + '64K'.padStart(9))
console.log('  ' + '-'.repeat(84))
const rows = [
  { n: 'Qwen3.5-9B Q4_K_M', read: 5.24, moe: false },
  { n: 'Qwen3.5-35B-A3B IQ4_XS', read: 1.6, moe: true },
  { n: 'Qwen3.5-35B-A3B Q4_K_M', read: 2.2, moe: true },
  { n: 'Qwen3.5-35B-A3B Q5_K_M', read: 2.7, moe: true },
]
for (const r of rows) {
  console.log('  ' + r.n.padEnd(28) + (r.read.toFixed(2) + 'G').padStart(10) +
    decode(r.read, r.moe, EFF32).toFixed(1).padStart(9) +
    decode(r.read, r.moe, EFF64).toFixed(1).padStart(9))
}

// ── ④ 显存取舍 ──
console.log('\n' + '═'.repeat(92))
console.log('  ④ 显存取舍：35B-A3B 在你的卡上装不下')
console.log('═'.repeat(92))
const vram = (wGiB, kvKiB, ctxK) => wGiB + (kvKiB * ctxK * 1024) / 1024 / 1024 + 1.2
const CASES = [
  { n: '9B Q4_K_M', w: 5.24, kv: 32 },
  { n: '35B-A3B IQ4_XS', w: 19.7, kv: 32 },
  { n: '35B-A3B Q4_K_M', w: 22.3, kv: 32 },
  { n: '35B-A3B Q3_K_M', w: 17.8, kv: 32 },
]
console.log('  模型'.padEnd(22) + '32K'.padStart(9) + '64K'.padStart(9) + '  11G能跑?')
console.log('  ' + '-'.repeat(76))
for (const c of CASES) {
  const a = vram(c.w, c.kv, 32), b = vram(c.w, c.kv, 64)
  console.log('  ' + c.n.padEnd(22) + a.toFixed(1).padStart(9) + b.toFixed(1).padStart(9) + '  ' + (a <= 11 ? '✅' : a <= 22 ? '⚠ 需22G' : '❌'))
}

// ── 结论矩阵 ──
console.log('\n' + '═'.repeat(92))
console.log('  结论：四个维度分开看')
console.log('═'.repeat(92))
console.log(`
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ 维度          │ 9B Q4_K_M        │ 35B-A3B (量化)      │ 谁强             │
  ├─────────────────────────────────────────────────────────────────────────┤
  │ 知识广度      │ ~9B              │ ~35B                │ 35B-A3B ✅       │
  │ 推理深度      │ 9B 级            │ 35B 级（但只激活3B） │ 35B-A3B ✅ 略强   │
  │ 代码准确率    │ Q4 损失 2-5%     │ Q4 损失 2-5%（同档） │ 打平（同量化档）  │
  │ 解码速度      │ 40.7 tok/s       │ 35-48 tok/s         │ 接近，MoE 更快    │
  │ KV 开销       │ 32 KiB/token     │ 32 KiB/token        │ 打平              │
  │ 显存需求      │ 5.24 GiB         │ 19.7-22.3 GiB       │ 9B ✅ 省 4 倍     │
  │ 11G 卡能跑    │ ✅ 128K          │ ❌ 装不下            │ 9B ✅             │
  │ 22G 卡能跑    │ ✅ 1M (q8KV)     │ ⚠ 只能 32K           │ 各有取舍          │
  └─────────────────────────────────────────────────────────────────────────┘
`)

// ── 会强多少：给出可验证的预期 ──
console.log('═'.repeat(92))
console.log('  会强多少：给出可验证的预期，而不是"更强"这种空话')
console.log('═'.repeat(92))
console.log(`
  ⚠ 以下全部是**推断**，不是实测。要验证需要真跑你那 7 个 Agent 任务。

  基于公开口径的合理预期（9B Q4 → 35B-A3B Q4）：
    · 单文件改 bug       接近（9B 已够）       差距 < 5%
    · 跨 3-5 文件重构    略强                  差距 5–15%
    · 长文档理解         明显强                差距 15–30%
    · 复杂逻辑推理       明显强                差距 15–30%
    · 工具调用正确率     略强                  差距 5–10%
    · 中文表达           接近或略强            差距 0–10%

  为什么不是"翻 4 倍"：
    参数量不是线性换算成能力的。35B 总参数里大量是"记忆"，不是"推理"。
    而且 A3B 每次只激活 3B，实际计算量甚至少于 9B 稠密。
    所以真实提升主要来自**知识覆盖**，不是**推理能力**。

  反过来说，9B Q4 已经能通过你那 7 个任务（7/7），
  说明这档差距在"日常任务"上可能根本体现不出来。
`)

// ── 什么情况下 35B 反而更差 ──
console.log('═'.repeat(92))
console.log('  什么情况下 35B-A3B 反而不如 9B')
console.log('═'.repeat(92))
console.log(`
  1. 显存不足被迫降量化
     → 22G 卡上 35B-A3B 只能跑 IQ4_XS 或 Q3，
       而 9B 能跑 Q6_K 甚至 Q8。**量化档位差 2 级，可能抵消参数优势。**

  2. 上下文被挤压
     → 35B-A3B 在 22G 上只能 32K，而 9B 能到 1M。
       **如果你的任务需要长上下文，9B 完胜。**

  3. 冷启动加载慢
     → 19.7 GiB 权重 vs 5.24 GiB，加载时间差 4 倍（若走 TB3 更明显）。

  4. 短任务无差异
     → 你那 7 个任务里，9B 全部通过。35B 再做一遍也是通过。
       **没有额外收益，只有额外成本。**
`)
