/**
 * BMS v1 评分入口。
 *
 *   node local-llm-benchmark/scoring/bms.mjs                   # 全部场景
 *   node local-llm-benchmark/scoring/bms.mjs --profile coding
 *   node local-llm-benchmark/scoring/bms.mjs --json
 *   node local-llm-benchmark/scoring/bms.mjs --explain "Qwen3.5-9B Q4_K_M"
 *   node local-llm-benchmark/scoring/bms.mjs --self-test       # 验证评分逻辑不荒谬
 */
import fs from 'node:fs'
import path from 'node:path'
import { PROFILES, scoreModel, checkGates, DIMENSIONS } from './bms-rules.mjs'
import { EVIDENCE, PARAM_BANDS } from './bms-core.mjs'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const argv = process.argv.slice(2)
const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
const AS_JSON = argv.includes('--json')
const SELF_TEST = argv.includes('--self-test')
const EXPLAIN = argOf('--explain')
const ONLY = argOf('--profile')

const data = JSON.parse(fs.readFileSync(path.join(HERE, 'models.json'), 'utf8'))
const models = data.models

// ══════════════════════════════════════════════════════════
// 自检：评分系统不能产出荒谬结果
// ══════════════════════════════════════════════════════════
if (SELF_TEST) {
  const failures = []
  const ok = (cond, msg) => { if (!cond) failures.push(msg) }

  // 1. 无任何证据的大模型不能得正分
  const ghost = {
    name: 'GHOST-200B', paramsB: 200, quant: 'Q4_K_M', loadStatus: 'OK',
    measured: { contextVerifiedTier: 65536, prefillSecAt60K: 60 },
    evidence: { context: 'F', prefill: 'F', decode: 'F', longCtx: 'F', agent: 'F',
      structuredOutput: 'F', coding: 'F', chinese: 'F', engineering: 'F', multimodal: 'F', longRun: 'F' },
  }
  const gs = scoreModel(ghost, 'general')
  ok(gs.capabilityWithBonus === 0, `无证据的 200B 模型能力分应为 0，实际 ${gs.capabilityWithBonus}`)
  ok(gs.final === 0, `无证据的 200B 模型总分应为 0，实际 ${gs.final}`)

  // 2. 参数加成不能把 0 变成正数
  ok(gs.capabilityWithBonus <= PARAM_BANDS[PARAM_BANDS.length - 1].bonus * 0, '参数加成不该产生分')

  // 3. 门禁未过 = 0 分
  const noCtx = {
    name: 'NO-CTX', paramsB: 9, quant: 'Q4_K_M', loadStatus: 'OK',
    measured: { contextVerifiedTier: 8192, prefillSecAt60K: 30 },
    evidence: { context: 'A', prefill: 'A' },
  }
  ok(scoreModel(noCtx, 'general').final === 0, 'G2 未过应得 0 分')

  // 4. 同数据下大参数档不能因为参数量反超
  const base = {
    name: 'SAME', quant: 'Q4_K_M', loadStatus: 'OK',
    measured: {
      contextVerifiedTier: 65536, prefillSecAt60K: 60, decodeTps: 40, vramGiB: 8,
      longCtx: { passed: 8, total: 8 }, agent: { passed: 7, total: 7 },
      structuredOutput: true, toolCallParse: true,
      coding: { passed: 4, total: 4 }, chinese: { passed: 5, total: 5 },
    },
    evidence: { context: 'A', prefill: 'A', decode: 'A', longCtx: 'A', agent: 'A',
      structuredOutput: 'A', coding: 'A', chinese: 'A', engineering: 'F', multimodal: 'F', longRun: 'F' },
  }
  const small = scoreModel({ ...base, paramsB: 9 }, 'general')
  const big = scoreModel({ ...base, paramsB: 122 }, 'general')
  ok(big.capabilityWithBonus >= small.capabilityWithBonus, '大参数档在同数据下不应低于小模型')
  ok(big.capabilityWithBonus - small.capabilityWithBonus <= 15,
    `参数加成幅度过大：差 ${(big.capabilityWithBonus - small.capabilityWithBonus).toFixed(1)} 分`)

  // 5. ceiling 必须生效：小模型的满分被压住
  const perfectSmall = scoreModel({
    ...base, paramsB: 3,
    measured: { ...base.measured, contextVerifiedTier: 524288 },
    evidence: { ...base.evidence, engineering: 'A', multimodal: 'A', longRun: 'A' },
  }, 'general')
  ok(perfectSmall.capabilityWithBonus <= PARAM_BANDS[0].ceiling,
    `<3B 满分应被压到 ${PARAM_BANDS[0].ceiling}，实际 ${perfectSmall.capabilityWithBonus}`)

  // 6. 证据等级必须单调：同一数据，A 不能低于 B
  const evA = scoreModel({ ...base, evidence: Object.fromEntries(Object.keys(base.evidence).map((k) => [k, 'A'])) }, 'general')
  const evB = scoreModel({ ...base, evidence: Object.fromEntries(Object.keys(base.evidence).map((k) => [k, 'B'])) }, 'general')
  ok(evA.final > evB.final, `A 级证据应高于 B 级：${evA.final} vs ${evB.final}`)

  // 7. 不同 profile 必须真的改变分数（不是必须改变名次）
  //    名次不变是数据的真实反映：如果 A 在所有维度都强于 B，换场景也该是 A 赢。
  //    所以自检对象是"权重在起作用"，不是"名次必须翻转"。
  const perProfile = {}
  for (const pk of Object.keys(PROFILES)) {
    perProfile[pk] = models.map((m) => scoreModel(m, pk).final)
  }
  const generalScores = perProfile.general
  const otherScores = Object.entries(perProfile).filter(([k]) => k !== 'general')
  const distinct = otherScores.some(([, arr]) => arr.some((s, i) => Math.abs(s - generalScores[i]) > 1))
  ok(distinct, '不同 profile 的分数应有可观察差异（>1 分），否则场景权重没起作用')

  // 8. 真实模型必须有人入榜（否则门禁太严）
  const eligible = models.filter((m) => checkGates(m).all)
  ok(eligible.length >= 1, `应至少 1 个真实模型通过门禁，实际 ${eligible.length}`)

  if (failures.length) {
    console.log('✗ 自检失败：')
    for (const f of failures) console.log('   · ' + f)
    process.exit(1)
  }
  console.log(`✓ 自检通过（8 项）`)
  console.log(`  入榜模型：${eligible.map((m) => m.shortName).join(', ')}`)
  process.exit(0)
}

// ══════════════════════════════════════════════════════════
// explain：单个模型的完整拆解
// ══════════════════════════════════════════════════════════
if (EXPLAIN) {
  const m = models.find((x) => x.name === EXPLAIN || x.shortName === EXPLAIN)
  if (!m) {
    console.error(`✗ 找不到模型：${EXPLAIN}`)
    console.error(`  可用：${models.map((x) => x.name).join(' | ')}`)
    process.exit(1)
  }
  for (const pk of Object.keys(PROFILES)) {
    const r = scoreModel(m, pk)
    console.log(`\n${'═'.repeat(76)}`)
    console.log(`  ${r.model}  —  ${r.profileLabel}`)
    console.log('═'.repeat(76))
    console.log(`  参数档 ${r.band}  ·  量化 ${r.quant} (保真 ${(r.quantFactor * 100).toFixed(0)}%)  ·  ceiling ${r.ceiling}  ·  加成 +${(r.bandBonus * 100).toFixed(0)}%`)
    console.log(`  门禁：${r.gates.all ? '通过' : '未通过 → ' + r.gates.results.filter((g) => !g.pass).map((g) => g.id).join(',')}`)
    console.log()
    console.log('  维度         轴      权重  原始值          曲线分  覆盖  证据  最终分')
    console.log('  ' + '-'.repeat(74))
    for (const [code, d] of Object.entries(r.dimensions)) {
      if (d.skipped) { console.log(`  ${code.padEnd(4)} ${d.name.padEnd(14)} (本场景不计)`); continue }
      const rawStr = d.raw === null ? '未测' : (typeof d.raw === 'number' ? d.raw.toFixed(3) : String(d.raw))
      // 原始值有、但证据=0，说明"测过但样本太少"，跟"完全没测"要分开显示
      const note = d.raw !== null && d.evidence === 'F' ? '  ← 样本不足，不予计分' : ''
      console.log(
        `  ${code.padEnd(4)} ${d.name.padEnd(13)} ${d.axis === 'capability' ? '能力' : '效率'}  ${String(d.weight).padStart(3)}  ` +
        `${rawStr.padEnd(15)} ${String(d.curve ?? '-').padStart(5)}  ${String(d.coverage).padStart(4)}  ${d.evidence}     ${String(d.score).padStart(5)}${note}`
      )
    }
    console.log('  ' + '-'.repeat(74))
    console.log(`  能力轴 ${r.capabilityRaw} → ×(1+${(r.bandBonus * 100).toFixed(0)}%) → 受 ceiling ${r.ceiling} 限 → ${r.capabilityWithBonus}`)
    console.log(`  效率轴 ${r.efficiency}`)
    console.log(`  总分 = (能力 ${r.capabilityWithBonus} + 效率 ${r.efficiency}) / 2 = ${r.final}`)
    console.log(`  证据覆盖 ${Math.round(r.evidenceCoverage * 100)}%（未覆盖的权重维度记 0 分）`)
    if (r.source) console.log(`  来源：${r.source}`)
  }
  process.exit(0)
}

// ══════════════════════════════════════════════════════════
// 排名输出
// ══════════════════════════════════════════════════════════
const profileKeys = ONLY ? [ONLY] : Object.keys(PROFILES)
if (ONLY && !PROFILES[ONLY]) {
  console.error(`✗ 未知 profile: ${ONLY}；可用：${Object.keys(PROFILES).join(', ')}`)
  process.exit(1)
}

const all = {}
for (const pk of profileKeys) all[pk] = models.map((m) => scoreModel(m, pk)).sort((a, b) => b.final - a.final)

if (AS_JSON) {
  console.log(JSON.stringify({ generatedAt: new Date().toISOString(), evidenceScale: EVIDENCE, results: all }, null, 2))
  process.exit(0)
}

for (const pk of profileKeys) {
  const rows = all[pk]
  console.log(`\n${'═'.repeat(84)}`)
  console.log(`  ${PROFILES[pk].label}  (${pk})`)
  console.log('═'.repeat(84))
  console.log('  #  模型'.padEnd(28) + '参数档'.padEnd(9) + '能力'.padStart(7) + '效率'.padStart(7) + '总分'.padStart(8) + '证据'.padStart(7))
  console.log('  ' + '-'.repeat(82))
  let rank = 0
  for (const r of rows) {
    if (!r.eligible) {
      const f = r.gates.results.filter((g) => !g.pass).map((g) => g.id).join(',')
      console.log(`  —   ${r.model.padEnd(26)} ${r.band.padEnd(9)} 未过门禁 ${f}`)
      continue
    }
    rank++
    console.log(
      `  ${String(rank).padStart(2)}. ${r.model.padEnd(26)}${r.band.padEnd(9)}` +
      String(r.capabilityWithBonus).padStart(7) + String(r.efficiency).padStart(7) +
      String(r.final).padStart(8) + `${Math.round(r.evidenceCoverage * 100)}%`.padStart(7)
    )
  }
}

console.log(`\n${'─'.repeat(84)}`)
console.log('证据等级：A=本机可复现(×1.00) B=本机单次(×0.90) C=第三方同档(×0.75)')
console.log('          D=第三方异硬件(×0.55) E=厂商宣称(×0.30) F=无数据(×0.00)')
console.log('未过门禁（G1可加载 / G2上下文≥32K实测 / G3 60K预填充≤300s / G4工具可解析）不入榜。')
console.log('详细拆解：node bms.mjs --explain "<模型名>"   自检：--self-test')
