/**
 * 市面本地可部署模型清单（用于评分台估算）。
 *
 * 严格分区：
 *   measured  —— 本机真实测过的值，没有就是 null
 *   externalRef —— 第三方实测引用（含来源与硬件），不是我的数据
 *   derived   —— 按带宽模型推算，明确标注"推算"
 *   nothing   —— 完全没数据
 *
 * 生成 models-market.json。
 */
import fs from 'node:fs'
import path from 'node:path'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))

const F = null // 表示"无数据"

/** 空测量骨架，避免每处手抄 */
const emptyMeasured = () => ({
  contextVerifiedTier: F,
  prefillSecAt60K: F,
  decodeTps: F,
  vramGiB: F,
  longCtx: F,
  agent: F,
  structuredOutput: F,
  toolCallParse: F,
  coding: F,
  chinese: F,
  multimodalVerified: false,
  longRun: F,
})

const allF = (over = {}) => ({
  context: 'F', prefill: 'F', decode: 'F', longCtx: 'F', agent: 'F',
  structuredOutput: 'F', coding: 'F', chinese: 'F', engineering: 'F',
  multimodal: 'F', longRun: 'F', ...over,
})

const models = [
  // ── 本机实测 ──
  {
    id: 'qwen35-9b', name: 'Qwen3.5-9B', paramsB: 9, isMoE: false, activeB: 9,
    quant: 'Q4_K_M', fileGiB: 5.24, arch: 'qwen35 · 32层/8全注意力',
    vendor: 'Qwen', release: '2026', tier: 'local-11g',
    measured: {
      ...emptyMeasured(),
      contextVerifiedTier: 131072, prefillSecAt60K: 36.5, decodeTps: 58.97, vramGiB: 8.36,
      longCtx: { passed: 8, total: 8 }, agent: { passed: 7, total: 7 },
      structuredOutput: true, toolCallParse: true,
      coding: { passed: 4, total: 4 }, chinese: { passed: 1, total: 1 },
    },
    evidence: allF({ context: 'A', prefill: 'A', decode: 'A', longCtx: 'B', agent: 'B',
      structuredOutput: 'B', coding: 'B', chinese: 'B' }),
    note: '本报告唯一多维度实测的模型',
    dataTier: 'measured',
  },
  {
    id: 'gemma4-12b-qat', name: 'Gemma 4 12B QAT', paramsB: 12, isMoE: false, activeB: 12,
    quant: 'QAT-Q4', fileGiB: 6.50, arch: 'gemma4 · 48层/8全局+40滑动',
    vendor: 'Google', release: '2026', tier: 'local-11g',
    measured: {
      ...emptyMeasured(),
      contextVerifiedTier: 65536, prefillSecAt60K: 64.0, decodeTps: 50.86, vramGiB: 9.26,
      longCtx: { passed: 7, total: 8 }, agent: { passed: 7, total: 7 },
      structuredOutput: true, toolCallParse: true,
      coding: { passed: 4, total: 4 }, chinese: { passed: 1, total: 1 },
    },
    evidence: allF({ context: 'A', prefill: 'A', decode: 'A', longCtx: 'B', agent: 'B',
      structuredOutput: 'B', coding: 'B', chinese: 'B' }),
    note: '128K 两次复测均 188.9s 超时；默认开思考需 reasoning_effort=none',
    dataTier: 'measured',
  },
  {
    id: 'mimo26-9b', name: 'MiMo-V2.6-9B', paramsB: 9, isMoE: false, activeB: 9,
    quant: 'Q4_K_M', fileGiB: 5.43, arch: 'qwen35 · 32层/8全注意力（与 Qwen3.5-9B 同形）',
    vendor: 'Xiaomi (蒸馏到 Qwen 底座)', release: '2026', tier: 'local-11g',
    measured: {
      ...emptyMeasured(),
      contextVerifiedTier: 131072, prefillSecAt60K: 39.6, decodeTps: 59.05, vramGiB: 8.46,
      longCtx: { passed: 7, total: 8 }, agent: { passed: 7, total: 7 },
      structuredOutput: true, toolCallParse: true,
      coding: { passed: 4, total: 4 }, chinese: { passed: 1, total: 1 },
    },
    evidence: allF({ context: 'A', prefill: 'A', decode: 'A', longCtx: 'B', agent: 'B',
      structuredOutput: 'B', coding: 'B', chinese: 'B' }),
    note: '128K 两次 PASS(153/136s)；工具参数格式不合规 51/76 被拒；count-facts 歧义题',
    dataTier: 'measured',
  },
  {
    id: 'qwen35-dsv4-9b', name: 'Qwen3.5-9B-DeepSeek-V4-Flash', paramsB: 9, isMoE: false, activeB: 9,
    quant: 'Q4_K_S', fileGiB: 5.0, arch: 'qwen35 · 蒸馏+imatrix',
    vendor: 'Jackrong (社区)', release: '2026', tier: 'local-11g',
    measured: { ...emptyMeasured(), contextVerifiedTier: 163840, decodeTps: 49.5 },
    evidence: allF({ context: 'A', decode: 'A' }),
    note: '只做过档位扫描（32K 固定前缀），没测 60K 预填充与任务能力',
    dataTier: 'measured-partial',
  },

  // ── 本机有但从未加载 ──
  {
    id: 'qwen35-35b-a3b', name: 'Qwen3.5-35B-A3B', paramsB: 35, isMoE: true, activeB: 3,
    quant: 'IQ4_XS', fileGiB: 19.70, arch: 'qwen35moe · 35B总/3B激活',
    vendor: 'Qwen', release: '2026', tier: 'local-22g',
    measured: emptyMeasured(), evidence: allF(),
    note: '本机有 GGUF 但从未加载；11GB 装不下',
    dataTier: 'none',
  },
  {
    id: 'qwen35-27b', name: 'Qwen3.5-27B', paramsB: 27, isMoE: false, activeB: 27,
    quant: 'Q4_K_M', fileGiB: 17.98, arch: 'dense',
    vendor: 'Qwen', release: '2026', tier: 'local-22g',
    measured: emptyMeasured(), evidence: allF(),
    note: '本机未下载；体积来自 bartowski 发布页（外部）',
    dataTier: 'none',
  },

  // ── 只有第三方/推算 ──
  {
    id: 'qwen35-122b-a10b', name: 'Qwen3.5-122B-A10B', paramsB: 122, isMoE: true, activeB: 10,
    quant: 'Q6_K', fileGiB: 104, arch: 'qwen35moe · 122B总/10B激活',
    vendor: 'Qwen', release: '2026', tier: 'local-128g',
    measured: emptyMeasured(), evidence: allF(),
    external: { decodeTps: 14, source: 'Llama Builds · DGX Spark Q6_K', level: 'D' },
    note: '需 128GB 级设备', dataTier: 'external',
  },
  {
    id: 'qwen36-35b-a3b', name: 'Qwen3.6-35B-A3B', paramsB: 35, isMoE: true, activeB: 3,
    quant: 'Q4', fileGiB: 20.76, arch: 'qwen36moe · 35B总/3B激活',
    vendor: 'Qwen', release: '2026', tier: 'local-24g',
    measured: emptyMeasured(), evidence: allF(),
    external: { decodeTps: 32, source: 'Llama Builds · DGX Spark Q8_0', level: 'D' },
    note: '新一代；DGX Spark 上的首选推荐', dataTier: 'external',
  },
  {
    id: 'qwen38-27b', name: 'Qwen3.8-27B', paramsB: 27, isMoE: false, activeB: 27,
    quant: 'Q4', fileGiB: 16, arch: 'dense',
    vendor: 'Qwen', release: '2026', tier: 'local-24g',
    measured: emptyMeasured(), evidence: allF(),
    external: { decodeTps: 48, source: 'MacStories via VDF · M5 Ultra Q4', level: 'D' },
    note: '3.8 代；不能与 3.5/3.6 跑分串接为同一模型', dataTier: 'external',
  },
  {
    id: 'gemma4-26b-a4b', name: 'Gemma 4 26B-A4B', paramsB: 26, isMoE: true, activeB: 4,
    quant: 'Q4', fileGiB: 15, arch: 'gemma4moe · 26B总/4B激活',
    vendor: 'Google', release: '2026', tier: 'local-24g',
    measured: emptyMeasured(), evidence: allF(),
    note: '任务书 §五 列为纸面候选', dataTier: 'none',
  },
  {
    id: 'gpt-oss-20b', name: 'gpt-oss-20b', paramsB: 21, isMoE: true, activeB: 3.6,
    quant: 'MXFP4', fileGiB: 15, arch: 'gpt-oss MoE 21B/3.6B',
    vendor: 'OpenAI', release: '2025', tier: 'local-24g',
    measured: emptyMeasured(), evidence: allF(),
    external: { decodeTps: 43, source: 'Llama Builds · DGX Spark', level: 'D' },
    note: '开源权重', dataTier: 'external',
  },
  {
    id: 'gpt-oss-120b', name: 'gpt-oss-120b', paramsB: 117, isMoE: true, activeB: 5.1,
    quant: 'MXFP4', fileGiB: 63, arch: 'gpt-oss MoE 117B/5.1B',
    vendor: 'OpenAI', release: '2025', tier: 'local-128g',
    measured: emptyMeasured(), evidence: allF(),
    external: { decodeTps: 41, source: 'Spheron · DGX Spark', level: 'D' },
    note: '需大内存设备', dataTier: 'external',
  },
  {
    id: 'llama33-70b', name: 'Llama 3.3 70B', paramsB: 70, isMoE: false, activeB: 70,
    quant: 'Q8_0', fileGiB: 81, arch: 'dense',
    vendor: 'Meta', release: '2024', tier: 'local-96g',
    measured: emptyMeasured(), evidence: allF(),
    external: { decodeTps: 2.7, source: 'Llama Builds · DGX Spark Q8_0', level: 'D' },
    note: '发布超 12 个月，按任务书 §3.1 仅作基线', dataTier: 'external',
  },
  {
    id: 'glm53-flash', name: 'GLM-5.3-Flash', paramsB: 30, isMoE: true, activeB: 3,
    quant: 'Q4', fileGiB: 28.4, arch: 'GLM MoE 30B/3B',
    vendor: 'Zhipu', release: '2026', tier: 'local-32g',
    measured: emptyMeasured(), evidence: allF(),
    note: '体积来自 VDF 文章（外部）；中文能力强但未实测', dataTier: 'none',
  },
  {
    id: 'mistral-medium-35', name: 'Mistral Medium 3.5', paramsB: 40, isMoE: false, activeB: 40,
    quant: 'Q4', fileGiB: 24, arch: 'dense',
    vendor: 'Mistral', release: '2026', tier: 'local-32g',
    measured: emptyMeasured(), evidence: allF(),
    note: '纸面候选', dataTier: 'none',
  },
  {
    id: 'lfm25-8b-a1b', name: 'LFM2.5-8B-A1B', paramsB: 8, isMoE: true, activeB: 1,
    quant: 'Q4_K_M', fileGiB: 5, arch: 'lfm2moe · 8B总/1B激活',
    vendor: 'Liquid AI', release: '2026', tier: 'local-11g',
    measured: emptyMeasured(), evidence: allF(),
    note: '本机有但未测；MoE 小模型，长上下文是强项（未验证）', dataTier: 'none',
  },
  {
    id: 'qwen25-coder-7b', name: 'Qwen2.5-Coder-7B', paramsB: 7, isMoE: false, activeB: 7,
    quant: 'Q4_K_M', fileGiB: 4.7, arch: 'qwen2 dense',
    vendor: 'Qwen', release: '2024', tier: 'local-11g',
    measured: emptyMeasured(), evidence: allF(),
    note: '老一代（>12 月）但代码社区口碑好；原生上下文短', dataTier: 'none',
  },
  {
    id: 'starcoder2-7b', name: 'StarCoder2-7B', paramsB: 7, isMoE: false, activeB: 7,
    quant: 'Q8_0', fileGiB: 7.2, arch: 'starcoder2 dense',
    vendor: 'BigCode', release: '2024', tier: 'local-11g',
    measured: emptyMeasured(), evidence: allF(),
    note: '训练上下文仅 16K，按 G2 门禁会直接淘汰', dataTier: 'none',
  },
]

const out = {
  meta: {
    version: 1,
    generatedAt: new Date().toISOString(),
    referenceHardware: [
      { id: 'rtx2080ti-11g', name: 'RTX 2080 Ti 11GB (TB3)', bwGBs: 616, vramGiB: 11, priceCny: 0, note: '已有' },
      { id: 'rtx3090-24g', name: 'RTX 3090 24GB (二手)', bwGBs: 936, vramGiB: 24, priceCny: 5500 },
      { id: 'rtx5090-32g', name: 'RTX 5090 32GB', bwGBs: 1792, vramGiB: 32, priceCny: 16000 },
      { id: 'm5max-128g', name: 'M5 Max 128GB', bwGBs: 614, vramGiB: 128, priceCny: 36700 },
      { id: 'm5ultra-256g', name: 'M5 Ultra 256GB', bwGBs: 1200, vramGiB: 256, priceCny: 68400 },
      { id: 'dgx-spark-128g', name: 'DGX Spark 128GB', bwGBs: 273, vramGiB: 119, priceCny: 50000 },
    ],
    warnings: [
      'measured 只有 4 个模型有值，其余全空 → 默认按 F(0分) 计',
      'external 是第三方实测，硬件不同，等级 D',
      'derived 由带宽模型推算，不是任何人的实测',
      '评分台允许调节"信任阈值"，但那是假设，不是证据',
    ],
  },
  models,
}

fs.writeFileSync(path.join(HERE, 'models-market.json'), JSON.stringify(out, null, 2))

const byTier = {}
for (const m of models) byTier[m.dataTier] = (byTier[m.dataTier] ?? 0) + 1
console.log(`已写 models-market.json：${models.length} 个模型`)
for (const [k, v] of Object.entries(byTier)) console.log(`  ${k.padEnd(18)} ${v}`)
