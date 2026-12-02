/**
 * BMS v1 — Benchmark & Merit Score
 * 本地大模型综合评分引擎
 *
 *   node local-llm-benchmark/scoring/bms.mjs                 # 全部场景排名
 *   node local-llm-benchmark/scoring/bms.mjs --profile coding
 *   node local-llm-benchmark/scoring/bms.mjs --json
 *   node local-llm-benchmark/scoring/bms.mjs --explain <模型名>
 *
 * 设计原则见 BMS-v1.md。核心是两条防呆：
 *   1) 参数只抬天花板，不直接发分 —— 否则量化差的 122B 会压过调好的 9B
 *   2) 未验证 = 0 分，不给安慰分 —— 否则"标称支持"会被当成"实测通过"
 */
import fs from 'node:fs'
import path from 'node:path'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const argv = process.argv.slice(2)
const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
const AS_JSON = argv.includes('--json')
const ONLY_PROFILE = argOf('--profile')

// ── 0. 证据等级：全局可信度乘数 ──
export const EVIDENCE = {
  A: { factor: 1.00, label: '本机实测·可复现' },
  B: { factor: 0.90, label: '本机实测·单次' },
  C: { factor: 0.75, label: '第三方·同硬件档' },
  D: { factor: 0.55, label: '第三方·异硬件' },
  E: { factor: 0.30, label: '厂商宣称' },
  F: { factor: 0.00, label: '无数据' },
}

// ── 1. 插值 ──
export function interp(x, anchors) {
  if (x === null || x === undefined || !Number.isFinite(x)) return null
  if (x <= anchors[0][0]) return anchors[0][1]
  const last = anchors[anchors.length - 1]
  if (x >= last[0]) return last[1]
  for (let i = 0; i < anchors.length - 1; i++) {
    const [x0, y0] = anchors[i]
    const [x1, y1] = anchors[i + 1]
    if (x >= x0 && x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)
  }
  return null
}

export function interpLog2(x, anchors) {
  if (x === null || x === undefined || !Number.isFinite(x) || x <= 0) return null
  return interp(Math.log2(x), anchors.map(([v, s]) => [Math.log2(v), s]))
}

// ── 2. 曲线（锚点来历见 BMS-v1.md §3）──
export const CURVE_CONTEXT = [
  [8192, 10], [16384, 25], [32768, 45], [65536, 65],
  [131072, 80], [262144, 92], [524288, 100],
]
export const CURVE_ACCURACY = [
  [0, 0], [0.5, 20], [0.7, 40], [0.85, 60], [0.95, 82], [1.0, 100],
]
export const CURVE_PREFILL_SEC = [
  [10, 100], [20, 95], [40, 88], [60, 82], [90, 74],
  [120, 68], [180, 60], [300, 35], [600, 12], [1200, 2],
]
export const CURVE_DECODE_TPS = [
  [2, 4], [5, 10], [10, 30], [20, 55], [40, 78], [60, 88], [100, 96], [200, 100],
]
export const CURVE_VRAM_EFF = [
  [1, 10], [2, 20], [4, 35], [8, 50], [16, 65], [32, 82], [64, 95], [128, 100],
]
// C9 上下文性价比：每 GiB 显存换到多少 K 上下文
// 锚点：9B@128K = 12.3 K/GiB，9B@512K = 22.9，27B@64K = 2.9
export const CURVE_CTX_EFF = [
  [1, 5], [2, 15], [4, 30], [8, 50], [12, 65], [20, 82], [40, 95], [80, 100],
]

// E5 每任务 token 消耗：越少越好（所以曲线是反向的）
// 锚点：本仓实测，带图谱约 46K，不带约 138K，全量 151 万
export const CURVE_TOKENS_PER_TASK = [
  [8000, 100], [16000, 92], [32000, 82], [48000, 74], [96000, 52],
  [160000, 32], [300000, 15], [1000000, 2],
]

export const CURVE_COST_PER_MTOK = [
  [0.5, 100], [1, 95], [3, 82], [10, 62], [30, 40], [100, 20], [300, 6], [1000, 1],
]

// ── 3. 参数区间：抬天花板 + 小幅加成 ──
export const PARAM_BANDS = [
  { min: 0, max: 3, label: '<3B', ceiling: 55, bonus: 0.00 },
  { min: 3, max: 9, label: '3–9B', ceiling: 82, bonus: 0.02 },
  { min: 9, max: 27, label: '9–27B', ceiling: 92, bonus: 0.04 },
  { min: 27, max: 70, label: '27–70B', ceiling: 100, bonus: 0.07 },
  { min: 70, max: 200, label: '70–200B', ceiling: 100, bonus: 0.10 },
  { min: 200, max: Infinity, label: '>200B', ceiling: 100, bonus: 0.12 },
]
export function paramBand(p) {
  return PARAM_BANDS.find((b) => p >= b.min && p < b.max) ?? PARAM_BANDS[PARAM_BANDS.length - 1]
}

// ── 4. 量化保真度（只在没实测时推断用）──
export const QUANT_FIDELITY = {
  'QAT-Q4': 1.00, 'Q8_0': 1.00, 'Q6_K': 0.99, 'Q5_K_M': 0.98, 'Q5_K_S': 0.97,
  'Q4_K_M': 0.95, 'IQ4_XS': 0.94, 'Q4_K_S': 0.93, 'Q4_0': 0.92,
  'IQ3_M': 0.72, 'Q3_K_M': 0.70, 'Q2_K': 0.45,
}
export function quantFactor(q) {
  if (!q) return 0.90
  const norm = (s) => String(s).toUpperCase().replace(/[-_]/g, '_')
  const key = norm(q)
  for (const [k, v] of Object.entries(QUANT_FIDELITY)) if (norm(k) === key) return v
  if (/QAT/i.test(q)) return 1.00
  if (/Q8/i.test(q)) return 1.00
  if (/Q6/i.test(q)) return 0.99
  if (/Q5/i.test(q)) return 0.97
  if (/IQ4|Q4_K_M/i.test(q)) return 0.95
  if (/Q4/i.test(q)) return 0.92
  if (/Q3|IQ3/i.test(q)) return 0.70
  if (/Q2|IQ2/i.test(q)) return 0.45
  return 0.90
}
