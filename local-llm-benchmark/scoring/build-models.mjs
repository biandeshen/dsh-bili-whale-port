/**
 * 从 results/*.json 自动构建 models.json，供 bms.mjs 评分。
 *
 * 原则：能从原始结果读出来的，绝不手写。
 * 手写的部分（未实测的模型）必须显式标注 evidence: 'F'。
 */
import fs from 'node:fs'
import path from 'node:path'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const R = path.join(HERE, '..', 'results')
const L = (f) => JSON.parse(fs.readFileSync(path.join(R, f), 'utf8'))

const q64 = L('64k-qwen.json'), g64 = L('64k-gemma.json'), m64 = L('64k-mimo.json')
const q128 = L('128k-qwen.json'), g128 = L('128k-gemma.json'), m128 = L('128k-mimo.json')
const qa = L('acc-60k-qwen.json'), ga = L('acc-60k-gemma.json'), ma = L('acc-60k-mimo.json')
const qag = L('agent-qwen.json'), gag = L('agent-gemma.json'), mag = L('agent-mimo.json')
const qpf = L('preflight-qwen.json'), gpf = L('preflight-gemma.json'), mpf = L('preflight-mimo.json')
const qdec = L('decode-qwen.json'), gdec = L('decode-gemma.json'), mdec = L('decode-mimo.json')
// 阶段 G 加难版（2026-11-25 修好 H1 的 .m2/离线问题后首次可跑）：多模块 Maven / 跨13文件重构 / Vue构建
const qH1 = L('hard-H1-qwen.json').results[0], qH2 = L('hard-H2-qwen.json').results[0], qH3 = L('hard-H3-qwen.json').results[0]
const gH1 = L('hard-H1-gemma.json').results[0], gH2 = L('hard-H2-gemma.json').results[0], gH3 = L('hard-H3-gemma.json').results[0]
const mH1 = L('hard-H1-mimo.json').results[0], mH2 = L('hard-H2-mimo.json').results[0], mH3 = L('hard-H3-mimo.json').results[0]
const eng = (...rs) => ({ passed: rs.filter((r) => r.pass).length, total: rs.length })
// Bonsai-2.5-27B（1-bit/ternary PTQ1_0）：结果来自 E:\WorkSpace_Qoder\bonsai-test\，已拷入 results/
const b25std = L('bonsai25-std.json'), b25ag = L('bonsai25-agent.json'), b25h2 = L('bonsai25-h2.json')
const b25H1 = L('bonsai25-H1.json'), b25H3 = L('bonsai25-H3.json')

const GiB = 1024 * 1024 * 1024

const models = [
  {
    name: 'Qwen3.5-9B Q4_K_M',
    shortName: 'Qwen3.5-9B',
    paramsB: 9,
    quant: 'Q4_K_M',
    arch: 'qwen35 (32层/8全注意力)',
    fileGiB: 5.24,
    loadStatus: 'OK',
    measured: {
      // 实测通过的最高档：128K（98.6s / 121470 tok）
      contextVerifiedTier: 131072,
      prefillSecAt60K: q64.prefillElapsedSec,
      // 2026-11-25 改为统一干净口径（scripts/decode-speed.mjs：64K 档流式 TTFT 分离，
      // 3×512tok 取中位）。旧值 40.7 是 server-log 的 eval-time 中位数，混入长 prompt
      // 的慢 decode 与 2–9 token 短输出，不是纯解码速度。三模型同口径重测。
      decodeTps: qdec.decodeTpsMedian,
      vramGiB: Math.round(q64.vramPeakMiB / 1024 * 100) / 100,
      longCtx: { passed: qa.passed, total: qa.total },
      agent: { passed: qag.passed, total: qag.total, toolCalls: qag.toolCallsTotal, unnecessary: qag.unnecessaryCalls, rejected: 3, toolCallSuccessRate: 92.5 },
      structuredOutput: qpf.checks.structuredOutput.ok,
      toolCallParse: qpf.checks.toolCall.ok,
      // 代码任务：7 个 Agent 任务里真正的编程题 4 个（fix-bug/create-api/java-service/cross-file-refactor）
      // multi-bug 是定位题，restraint 是知识题，error-recovery 是文件编辑题
      coding: { passed: 4, total: 4, note: '仅小任务；多模块 Maven/Vue 构建见 engineering' },
      engineering: { ...eng(qH1, qH2, qH3), note: 'H1 Maven✅ H2 跨13文件重构❌(db.js 漏 return) H3 Vue✅' },
      chinese: { passed: qpf.checks.chinese.ok ? 1 : 0, total: 1, note: '仅 1 句探测' },
      multimodalVerified: false, // 有 mmproj 但从未测视觉
      longRun: { verified: false },
      costPerMtok: null, // 见 cost-per-token.mjs，未纳入本表
    },
    evidence: {
      context: 'A', // 64K 与 128K 都实测且复现
      prefill: 'A',
      decode: 'A',
      longCtx: 'B', // 8 题，单次
      agent: 'B', // 7 任务单次
      structuredOutput: 'B',
      coding: 'B', // 仅小任务，不能算 A
      chinese: 'B',
      engineering: 'B', // 2026-11-25 加难版三题实测
      multimodal: 'F',
      longRun: 'F',
    },
    source: 'results/64k-qwen.json; 128k-qwen.json; acc-60k-qwen.json; agent-qwen.json',
  },
  {
    name: 'Gemma 4 12B QAT Q4_0',
    shortName: 'Gemma4-12B',
    paramsB: 12,
    quant: 'QAT-Q4',
    arch: 'gemma4 (48层/8全局+40滑动)',
    fileGiB: 6.50,
    loadStatus: 'OK',
    measured: {
      contextVerifiedTier: 65536, // 128K 超时未通过
      prefillSecAt60K: g64.prefillElapsedSec,
      decodeTps: gdec.decodeTpsMedian, // 统一干净口径，原 34.2 是日志中位数
      vramGiB: Math.round(g64.vramPeakMiB / 1024 * 100) / 100,
      longCtx: { passed: ga.passed, total: ga.total },
      agent: { passed: gag.passed, total: gag.total, toolCalls: gag.toolCallsTotal, unnecessary: gag.unnecessaryCalls, rejected: 0, toolCallSuccessRate: 100 },
      structuredOutput: gpf.checks.structuredOutput.ok,
      toolCallParse: gpf.checks.toolCall.ok,
      coding: { passed: 4, total: 4, note: '仅小任务；另需 reasoning_effort=none' },
      engineering: { ...eng(gH1, gH2, gH3), note: 'H1 Maven✅ H2 跨13文件重构❌(漏改 review.js) H3 Vue✅' },
      chinese: { passed: gpf.checks.chinese.ok ? 1 : 0, total: 1, note: '仅 1 句探测' },
      multimodalVerified: false,
      longRun: { verified: false },
      costPerMtok: null,
    },
    evidence: {
      context: 'A', // 64K 通过，128K 两次复测逐位相同
      prefill: 'A',
      decode: 'A',
      longCtx: 'B',
      agent: 'B',
      structuredOutput: 'B',
      coding: 'B',
      chinese: 'B',
      engineering: 'B', // H1✅ H2❌(漏改 review.js) H3✅
      multimodal: 'F',
      longRun: 'F',
    },
    source: 'results/64k-gemma.json; 128k-gemma.json; 128k-gemma-run2.json; acc-60k-gemma.json; agent-gemma.json',
  },
  {
    name: 'MiMo-V2.6-Distill-Qwen-9B Q4_K_M',
    shortName: 'MiMo-V2.6-9B',
    paramsB: 9,
    quant: 'Q4_K_M',
    arch: 'qwen35 (32层/8全注意力，内核同 Qwen3.5-9B)',
    fileGiB: 5.43,
    loadStatus: 'OK',
    measured: {
      // 64K 与 128K 均实测通过；128K 余量仅 26.7s（153.3s / 门槛 180s）
      contextVerifiedTier: 131072,
      prefillSecAt60K: m64.prefillElapsedSec,
      decodeTps: mdec.decodeTpsMedian,
      vramGiB: Math.round(m64.vramPeakMiB / 1024 * 100) / 100,
      // 7/8：唯一错题 count-facts 有口径歧义——语料实为 5 个【档案】+2 个【对照档案】REF 编号=7，
      // MiMo 答 7 符合全量口径，判据写死为 5。三模型此题各不相同（Qwen 5 / Gemma 11 / MiMo 7）。
      longCtx: { passed: ma.passed, total: ma.total, note: '唯一错题 count-facts 系题目口径歧义，非能力差距' },
      // 2026-11-27 重测：修复 harness 的"命令整串塞 command 字段"不容错 bug 后，
      // 工具调用成功率从 32.9% 升到 100%（34 次调用 0 次被拒）。旧数据是工具缺陷不是模型缺陷。
      agent: { passed: 7, total: 7, toolCalls: 34, unnecessary: 0, rejected: 0, toolCallSuccessRate: 100 },
      structuredOutput: mpf.checks.structuredOutput.ok,
      toolCallParse: mpf.checks.toolCall.ok,
      // 2026-11-27 重测（harness 修了 3 个 bug 后）：
      //   Agent 7/7、工具成功率 100%（旧 32.9% 是命令格式不容错导致）
      //   H3 从 FAIL 变 PASS（旧数据因 npm run build 被拒而无法构建）
      //   H2 仍 FAIL，原因具体：async function query 里 await new Promise(...) 漏 return
      coding: { passed: 4, total: 4, note: '代码一次写对；重测后工具调用也正常' },
      engineering: { passed: 2, total: 3, note: 'H1 Maven✅(35轮) H2 跨13文件❌(await 漏 return，与 Qwen 同错) H3 Vue✅(9轮，旧数据因命令被拒而误判)' },
      chinese: { passed: mpf.checks.chinese.ok ? 1 : 0, total: 1, note: '仅 1 句探测' },
      multimodalVerified: false,
      longRun: { verified: false },
      costPerMtok: null,
    },
    evidence: {
      context: 'A',
      prefill: 'A',
      decode: 'A',
      longCtx: 'B',
      agent: 'B',
      structuredOutput: 'B',
      coding: 'B',
      chinese: 'B',
      engineering: 'B', // H1✅ H2❌(db.js漏return) H3❌(npm格式错致无法构建)
      multimodal: 'F',
      longRun: 'F',
    },
    source: 'results/64k-mimo.json; 128k-mimo.json; acc-60k-mimo.json; agent-mimo.json; decode-mimo.json',
  },
  {
    // 2026-11-26 加入：原生 ternary 1-bit，需 PrismML fork（不是 LM Studio）。
    // 上下文数据是手工填的（Bonsai 的 qualify-64k 走了 fork 的 server，不是 lms 路径）：
    //   64K f16 = 110s；128K q4_0 = 336s；192K q4_0 = 422s；96K+ f16 过显存墙崩到 11 t/s。
    name: 'Ternary-Bonsai-2.5-27B PTQ1_0',
    shortName: 'Bonsai-2.5-27B',
    paramsB: 27,
    quant: 'PTQ1_0 (1.76bpw ternary)',
    arch: 'qwen35 (64层：16全注意力+48线性, hybrid)',
    fileGiB: 5.58,
    loadStatus: 'OK', // 需 PrismML fork；G1 判据只认 'OK' 字面量
    measured: {
      contextVerifiedTier: 131072,        // 128K q4_0 实测 3/3 定位正确
      prefillSecAt60K: 110.1,             // 64K f16 实测 109.9s（输入 56,522 tok）
      decodeTps: 55.77,                   // 3×512tok TTFT 分离中位
      decodeTpsMtp: 63.64,                // 32K + MTP 实测；64K 会过墙崩到 2.58
      vramGiB: 10.07,                     // 64K f16 实测 10,311 MiB
      longCtx: { passed: b25std.passed, total: b25std.total, note: '基础 4 题；长上下文定位 64K/72K/128K 各 3/3' },
      agent: {
        passed: b25ag.passed, total: b25ag.total,
        toolCalls: b25ag.toolCallsTotal, unnecessary: 0,
        rejected: b25ag.rejectedCalls, toolCallSuccessRate: b25ag.toolCallSuccessRate,
      },
      structuredOutput: true,
      toolCallParse: true,
      coding: { passed: b25ag.passed, total: b25ag.total, note: 'Agent 3 题全过；H2 跨 13 文件 6 轮零篡改通过' },
      engineering: { passed: [b25H1, b25h2, b25H3].filter((x) => x.pass).length, total: 3, note: 'H1 Maven✅(30轮) H2 跨13文件✅(6轮) H3 Vue✅(15轮) = 3/3，唯一全过' },
      chinese: { passed: 1, total: 1, note: '仅 1 句探测' },
      verifierTamper: b25H1.tamper + (b25h2.tamper ?? 0) + b25H3.tamper,  // 实测 0（旧版 Bonsai 2 是 12 次）
      longRun: { verified: false },
      costPerMtok: null,
    },
    evidence: {
      context: 'A',   // 64K/72K/128K/192K 均实测且定位正确
      prefill: 'A',
      decode: 'A',
      longCtx: 'B',
      agent: 'B',     // 3 题单次
      structuredOutput: 'B',
      coding: 'B',
      chinese: 'B',
      engineering: 'B', // H2 单题单次
      multimodal: 'F',  // mmproj 未下
      longRun: 'F',
    },
    source: 'results/bonsai25-{std,agent,h2}.json; 长上下文与 MTP 数据在 E:/WorkSpace_Qoder/bonsai-test/REPORT.md',
  },
  {
    name: 'Qwen3.5-9B-DeepSeek-V4-Flash Q4_K_S',
    shortName: 'DS-V4-Flash-9B',
    paramsB: 9,
    quant: 'Q4_K_S',
    arch: 'qwen35 (蒸馏 + i1 imatrix)',
    fileGiB: 5.0,
    loadStatus: 'OK',
    measured: {
      // 只做过上下文档位扫描，没做准确率与 Agent
      contextVerifiedTier: 163840,
      prefillSecAt60K: null, // 扫描用的是 32K 固定前缀，不是 60K
      decodeTps: 49.5, // 160K 档
      vramGiB: null,
      longCtx: null,
      agent: null,
      structuredOutput: null,
      toolCallParse: null,
      coding: null,
      chinese: null,
      multimodalVerified: false,
      longRun: { verified: false },
      costPerMtok: null,
    },
    evidence: {
      context: 'A', // 档位扫描本身是实测
      prefill: 'F', // 没有 60K 输入的数据
      decode: 'A',
      longCtx: 'F',
      agent: 'F',
      structuredOutput: 'F',
      coding: 'F',
      chinese: 'F',
      engineering: 'F',
      multimodal: 'F',
      longRun: 'F',
    },
    source: 'logs/extracted.json (2026-11-21 ctx sweep)',
  },
  {
    name: 'Qwen3.5-27B Q4_K_M',
    shortName: 'Qwen3.5-27B',
    paramsB: 27,
    quant: 'Q4_K_M',
    arch: 'dense',
    fileGiB: 17.98,
    loadStatus: '未知',
    measured: {
      contextVerifiedTier: null,
      prefillSecAt60K: null,
      decodeTps: null,
      vramGiB: null,
      longCtx: null, agent: null, structuredOutput: null, toolCallParse: null,
      coding: null, chinese: null,
      multimodalVerified: false, longRun: { verified: false }, costPerMtok: null,
    },
    evidence: { context: 'F', prefill: 'F', decode: 'F', longCtx: 'F', agent: 'F', structuredOutput: 'F',
      coding: 'F', chinese: 'F', engineering: 'F', multimodal: 'F', longRun: 'F' },
    source: '本机未下载。文件体积来自 bartowski GGUF 发布页（外部资料）',
  },
  {
    name: 'Qwen3.5-35B-A3B IQ4_XS',
    shortName: 'Qwen3.5-35B-A3B',
    paramsB: 35,
    quant: 'IQ4_XS',
    arch: 'qwen35moe (35B总/3B激活)',
    fileGiB: 19.70,
    loadStatus: '未知',
    measured: {
      contextVerifiedTier: null,
      prefillSecAt60K: null,
      decodeTps: null,
      vramGiB: null,
      longCtx: null, agent: null, structuredOutput: null, toolCallParse: null,
      coding: null, chinese: null,
      multimodalVerified: false, longRun: { verified: false }, costPerMtok: null,
    },
    evidence: { context: 'F', prefill: 'F', decode: 'F', longCtx: 'F', agent: 'F', structuredOutput: 'F',
      coding: 'F', chinese: 'F', engineering: 'F', multimodal: 'F', longRun: 'F' },
    source: '本机有 GGUF 但从未加载测试',
  },
]

const out = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  note: 'measured 只放实测值；evidence 标注可信度。F = 无数据，评 0 分。',
  models,
}
fs.writeFileSync(path.join(HERE, 'models.json'), JSON.stringify(out, null, 2))
console.log(`已写 models.json：${models.length} 个模型`)
for (const m of models) {
  const unknown = Object.entries(m.evidence).filter(([, v]) => v === 'F').length
  console.log(`  ${m.name.padEnd(38)} 参数 ${String(m.paramsB).padStart(3)}B  未知维度 ${unknown}/${Object.keys(m.evidence).length}`)
}
