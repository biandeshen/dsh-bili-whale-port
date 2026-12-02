/**
 * 导出 BMS 评分为 CSV（便于转交给其他 AI / 表格分析）。
 *   node local-llm-benchmark/scoring/export-csv.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { PROFILES, scoreModel, DIMENSIONS } from './bms-rules.mjs'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const models = JSON.parse(fs.readFileSync(path.join(HERE, 'models.json'), 'utf8')).models

const esc = (v) => {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

// ── 表 1：场景总分矩阵 ──
const profKeys = Object.keys(PROFILES)
const h1 = ['model', 'params_B', 'param_band', 'quant', 'eligible', ...profKeys.map((p) => `score_${p}`), 'evidence_coverage', 'source']
const rows1 = models.map((m) => {
  const scores = profKeys.map((p) => scoreModel(m, p))
  const r0 = scores[0]
  return [
    m.name, m.paramsB, r0.band, m.quant,
    r0.eligible ? 'Y' : 'N',
    ...scores.map((r) => r.final),
    `${Math.round(r0.evidenceCoverage * 100)}%`,
    m.source ?? '',
  ]
})

// ── 表 2：维度明细（general）──
const dimCodes = Object.keys(DIMENSIONS)
const h2 = ['model', 'profile', ...dimCodes.flatMap((c) => [`${c}_raw`, `${c}_score`, `${c}_ev`]), 'capability', 'efficiency', 'total']
const rows2 = []
for (const m of models) {
  for (const p of profKeys) {
    const r = scoreModel(m, p)
    if (!r.eligible) continue
    rows2.push([
      m.name, p,
      ...dimCodes.flatMap((c) => {
        const d = r.dimensions[c]
        if (!d || d.skipped) return ['', '', 'skip']
        return [d.raw ?? '', d.score, d.evidence]
      }),
      r.capabilityWithBonus, r.efficiency, r.final,
    ])
  }
}

const mk = (h, rows) => [h.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n') + '\n'

fs.writeFileSync(path.join(HERE, 'BMS-scores.csv'), mk(h1, rows1))
fs.writeFileSync(path.join(HERE, 'BMS-details.csv'), mk(h2, rows2))

// 自检列数
for (const [name, h, rows] of [['BMS-scores.csv', h1, rows1], ['BMS-details.csv', h2, rows2]]) {
  const bad = rows.filter((r) => r.length !== h.length)
  console.log(`${name}: ${h.length} 列 × ${rows.length} 行 ${bad.length ? `✗ ${bad.length} 行列数不符` : '✓'}`)
  if (bad.length) process.exit(1)
}
