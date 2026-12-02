/**
 * 生成 LOCAL-LLM-MATRIX.csv（每模型+量化一行）。
 * 用对象+固定列定义，避免手拼数组错位。
 */
import fs from 'node:fs'

const L = (f) => JSON.parse(fs.readFileSync(`local-llm-benchmark/results/${f}`, 'utf8'))
const q64 = L('64k-qwen.json'), g64 = L('64k-gemma.json')
const q128 = L('128k-qwen.json'), g128 = L('128k-gemma.json')
const qa = L('acc-60k-qwen.json'), ga = L('acc-60k-gemma.json')
const qag = L('agent-qwen.json'), gag = L('agent-gemma.json')

const HARD = 'Y9000X2020/TB3/2080Ti-11G/sm75/32G-RAM'
const avg = (j) => (j.results.reduce((s, r) => s + r.elapsedSec, 0) / j.results.length).toFixed(1)

const COLS = [
  'model', 'version_quant', 'params', 'dense_or_moe', 'special_opt', 'file_size_GiB', 'sha256_prefix',
  'source', 'download_status', 'load_status', 'hardware', 'ctx_tested',
  'ctx64_input_tok', 'ctx64_prefill_s', 'ctx64_prefill_tok_s', 'ctx64_vram_MiB', 'ctx64_verdict',
  'ctx128_input_tok', 'ctx128_prefill_s', 'ctx128_verdict',
  'gen_tok_s_64k', 'gen_tok_s_32k', 'longctx_pass', 'longctx_total',
  'agent_pass', 'agent_total', 'agent_tool_calls', 'agent_unnecessary', 'agent_avg_s',
  'stability', 'failure_reason', 'evidence_paths',
]

const rows = [
  {
    model: 'Qwen3.5-9B', version_quant: 'Q4_K_M', params: '9B', dense_or_moe: 'dense',
    special_opt: 'PTQ only; mmproj-vision present but unused', file_size_GiB: '5.24',
    sha256_prefix: 'cd76ec205963b3b3', source: 'hf:lmstudio-community/Qwen3.5-9B-GGUF',
    download_status: 'present(0 download)', load_status: 'OK', hardware: HARD,
    ctx_tested: '8K/16K/32K/64K/128K',
    ctx64_input_tok: q64.inputTokens, ctx64_prefill_s: q64.prefillElapsedSec.toFixed(1),
    ctx64_prefill_tok_s: q64.prefillTokPerSec, ctx64_vram_MiB: q64.vramPeakMiB, ctx64_verdict: q64.verdict,
    ctx128_input_tok: q128.inputTokens, ctx128_prefill_s: q128.prefillElapsedSec.toFixed(1), ctx128_verdict: q128.verdict,
    gen_tok_s_64k: '40.7', gen_tok_s_32k: '63.1',
    longctx_pass: qa.passed, longctx_total: qa.total,
    agent_pass: qag.passed, agent_total: qag.total, agent_tool_calls: qag.toolCallsTotal,
    agent_unnecessary: qag.unnecessaryCalls, agent_avg_s: avg(qag),
    stability: 'no crash; no real OOM in logs',
    failure_reason: '',
    evidence_paths: 'results/64k-qwen.json;results/128k-qwen.json;results/acc-60k-qwen.json;results/agent-qwen.json;logs/extracted.json',
  },
  {
    model: 'Gemma 4 12B it', version_quant: 'QAT-Q4_0', params: '12B', dense_or_moe: 'dense',
    special_opt: 'official QAT; sliding-window attn; mmproj-vision unused', file_size_GiB: '6.50',
    sha256_prefix: '929fde4e951e520b', source: 'hf:lmstudio-community/gemma-4-12B-it-QAT-GGUF',
    download_status: 'present(0 download)', load_status: 'OK (requires reasoning_effort=none)', hardware: HARD,
    ctx_tested: '8K/16K/32K/64K/128K',
    ctx64_input_tok: g64.inputTokens, ctx64_prefill_s: g64.prefillElapsedSec.toFixed(1),
    ctx64_prefill_tok_s: g64.prefillTokPerSec, ctx64_vram_MiB: g64.vramPeakMiB, ctx64_verdict: g64.verdict,
    ctx128_input_tok: g128.inputTokens, ctx128_prefill_s: g128.prefillElapsedSec.toFixed(1), ctx128_verdict: g128.verdict,
    gen_tok_s_64k: '34.2', gen_tok_s_32k: '50.3',
    longctx_pass: ga.passed, longctx_total: ga.total,
    agent_pass: gag.passed, agent_total: gag.total, agent_tool_calls: gag.toolCallsTotal,
    agent_unnecessary: gag.unnecessaryCalls, agent_avg_s: avg(gag),
    stability: 'no crash; default thinking eats output budget',
    failure_reason: '128K: 188.9s > 180s (compute-bound; reproduced twice bit-identical)',
    evidence_paths: 'results/64k-gemma.json;results/128k-gemma.json;results/128k-gemma-run2.json;results/acc-60k-gemma.json;results/agent-gemma.json;logs/extracted.json',
  },
  {
    model: 'Qwen3.5-9B-DeepSeek-V4-Flash', version_quant: 'Q4_K_S (i1 imatrix)', params: '9B', dense_or_moe: 'dense',
    special_opt: 'distillation + imatrix calibration', file_size_GiB: '5.0',
    sha256_prefix: '(not computed)', source: 'hf:Jackrong/Qwen3.5-9B-DeepSeek-V4-Flash-GGUF',
    download_status: 'present(0 download)', load_status: 'OK', hardware: HARD,
    ctx_tested: '32K/64K/128K/160K/192K/256K (ctx-sweep only)',
    ctx64_input_tok: '32457 (fixed prefix)', ctx64_prefill_s: 'n/a', ctx64_prefill_tok_s: '1937 @160K', ctx64_vram_MiB: 'not recorded', ctx64_verdict: 'ctx-sweep-only',
    ctx128_input_tok: '32457 (fixed prefix)', ctx128_prefill_s: 'n/a', ctx128_verdict: 'n/a',
    gen_tok_s_64k: '53.6', gen_tok_s_32k: '53.6',
    longctx_pass: 'not tested', longctx_total: 'n/a',
    agent_pass: 'not tested', agent_total: 'n/a', agent_tool_calls: 'n/a', agent_unnecessary: 'n/a', agent_avg_s: 'n/a',
    stability: 'no crash; KV spills at 192K',
    failure_reason: '192K ctx: prefill 43 tok/s (45x slower than 160K); 256K: 37 tok/s — KV spilled to RAM',
    evidence_paths: 'logs/extracted.json;scripts/bench-local-context.mjs',
  },
]

const esc = (v) => {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const csv = [COLS.join(','), ...rows.map((r) => COLS.map((c) => esc(r[c])).join(','))].join('\n') + '\n'
fs.writeFileSync('local-llm-benchmark/LOCAL-LLM-MATRIX.csv', csv)

// 自检：每行列数必须等于表头
const lines = csv.trim().split('\n')
const counts = lines.map((l) => l.split(',').length)
const ok = counts.every((c) => c === COLS.length)
console.log(`列数=${COLS.length} 行数=${lines.length} 每行列数: ${[...new Set(counts)].join(',')} → ${ok ? 'OK' : 'MISMATCH'}`)
if (!ok) process.exit(1)
