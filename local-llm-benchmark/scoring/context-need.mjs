/**
 * 上下文容量 vs 仓库规模：128K / 256K 到底够不够
 *
 * 关键：上下文不是"越大越好"，而是"能不能装下这次任务的输入"。
 * 所以要分两个问题：
 *   Q1 单次任务需要多大上下文？（实际任务，不是仓库总量）
 *   Q2 装下之后速度还剩多少？
 */
const GBs = 616, EFF32 = 0.573, EFF64 = 0.380, EFF128 = 0.372
const MOE = 0.33

// ── 你的仓库实测规模 ──
const repo = { chars: 5473300, files: 674, charsPerTok: 1.88 }
repo.tokens = repo.chars / repo.charsPerTok

console.log('═'.repeat(88))
console.log('  你的仓库实际规模（排除 host/ 宿主，只算本项目）')
console.log('═'.repeat(88))
console.log(`  ${repo.chars.toLocaleString()} 字符 / ${repo.files} 文件`)
console.log(`  ≈ ${Math.round(repo.tokens / 1000)}K token（按 1.88 字符/token 实测比例）`)
console.log()
console.log(`  128K 上下文装得下：  ${(131072 / repo.tokens * 100).toFixed(1)}% 的仓库`)
console.log(`  256K 上下文装得下：  ${(262144 / repo.tokens * 100).toFixed(1)}% 的仓库`)
console.log(`  1M  上下文装得下：   ${(1048576 / repo.tokens * 100).toFixed(1)}% 的仓库`)
console.log()
console.log('  ⚠ 结论：想"整个仓库一次塞进去"，128K 和 256K 都远远不够。')

// ── 但单次任务不需要整仓库 ──
console.log('\n' + '═'.repeat(88))
console.log('  单次任务实际需要多少（这才是决定"够不够"的）')
console.log('═'.repeat(88))

const TASKS = [
  { name: '单文件改 bug', files: 1, lo: 2, hi: 8, note: '一个文件 + 相关测试' },
  { name: '跨 3 文件改接口', files: 3, lo: 8, hi: 16, note: '调用方 + 被调方 + 类型定义' },
  { name: '跨 10 文件重构', files: 10, lo: 30, hi: 50, note: '一个模块的完整边界' },
  { name: '理解一个能力包', files: 15, lo: 40, hi: 60, note: 'packages/cap-vision 全量' },
  { name: '全量 specs 审查', files: 10, lo: 80, hi: 120, note: 'docs/specs 十个文件' },
  { name: '整个 packages/ 分析', files: 200, lo: 700, hi: 700, note: '192 万字符' },
  { name: '整个仓库', files: 674, lo: 2911, hi: 2911, note: '547 万字符' },
]
console.log('  任务'.padEnd(24) + '文件'.padStart(6) + '需要(K)'.padStart(11) + '64K'.padStart(7) + '128K'.padStart(7) + '256K'.padStart(7) + '  说明')
console.log('  ' + '-'.repeat(86))
const mark = (need, cap) => need <= cap ? '✅' : need <= cap * 2 ? '△' : '❌'
for (const t of TASKS) {
  console.log('  ' + t.name.padEnd(24) + String(t.files).padStart(6) +
    (t.lo === t.hi ? String(t.lo) : `${t.lo}–${t.hi}`).padStart(11) +
    mark(t.hi, 64).padStart(7) + mark(t.hi, 128).padStart(7) + mark(t.hi, 256).padStart(7) +
    '  ' + t.note)
}
console.log('\n  ✅ 装得下  △ 勉强（要压缩/裁剪）  ❌ 装不下')

// ── 各档位的实际可用模型与速度 ──
console.log('\n' + '═'.repeat(88))
console.log('  要 128K / 256K，硬件和模型怎么配')
console.log('═'.repeat(88))

const kv = (fullLayers, keyLen, valLen, heads) => heads * (keyLen + valLen) * fullLayers * 2 // bytes/token f16

const CONFIGS = [
  { name: 'Qwen3.5-9B Q4', wGiB: 5.24, kvPerTok: 32 * 1024, moe: false },
  { name: 'Qwen3.5-27B Q4', wGiB: 16.7, kvPerTok: 64 * 1024, moe: false },
  { name: 'Qwen3.5-35B-A3B IQ4', wGiB: 19.7, kvPerTok: 32 * 1024, moe: true, bytesRead: 1.6 },
  { name: 'Qwen3.5-35B-A3B Q4', wGiB: 22.3, kvPerTok: 32 * 1024, moe: true, bytesRead: 2.2 },
  { name: 'Gemma4-12B QAT', wGiB: 6.50, kvPerTok: 16 * 1024, moe: false, fixedMiB: 320 },
  { name: 'Qwen3.5-70B Q4', wGiB: 40, kvPerTok: 80 * 1024, moe: false },
]

function vramNeed(c, ctxTok) {
  const kvGiB = (c.kvPerTok * ctxTok) / 1024 ** 3
  const fixed = (c.fixedMiB || 0) / 1024
  return c.wGiB + kvGiB + fixed + 1.2
}

function decode(c, ctxTok) {
  const eff = ctxTok <= 32768 ? EFF32 : ctxTok <= 65536 ? EFF64 : EFF128
  const bytesRead = c.bytesRead ?? c.wGiB
  let tps = (GBs * eff) / bytesRead
  if (c.moe) tps *= MOE
  return tps
}

console.log('  模型'.padEnd(22) + '上下文'.padStart(8) + '显存需要'.padStart(10) + '解码tok/s'.padStart(11) + '  装在哪')
console.log('  ' + '-'.repeat(86))
for (const c of CONFIGS) {
  for (const ctx of [65536, 131072, 262144]) {
    const need = vramNeed(c, ctx)
    const tps = decode(c, ctx)
    const where = need <= 11 ? '11G' : need <= 22 ? '单22G' : need <= 24 ? '24G(3090)' : need <= 44 ? '双22G' : need <= 48 ? '48G' : '>48G'
    const fit = need <= 44 ? (need <= 11 ? '✅' : '✅') : '❌'
    console.log('  ' + c.name.padEnd(22) + (ctx / 1024 + 'K').padStart(8) +
      need.toFixed(1).padStart(10) + tps.toFixed(1).padStart(11) + '  ' + fit + ' ' + where)
  }
}
