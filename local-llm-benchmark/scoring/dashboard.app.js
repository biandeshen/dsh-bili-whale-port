// ── 证据等级 ──
const EVID = {
  A: { f: 1.00, label: '本机可复现' },
  B: { f: 0.90, label: '本机单次' },
  C: { f: 0.75, label: '第三方·同档' },
  D: { f: 0.55, label: '第三方·异硬件' },
  E: { f: 0.30, label: '厂商宣称' },
  F: { f: 0.00, label: '无数据' },
}
const EV_ORDER = ['A', 'B', 'C', 'D', 'E', 'F']
const evColor = (lv) => ({ A: '#3fb950', B: '#58a6ff', C: '#d29922', D: '#e3873c', E: '#f778ba', F: '#5d6a7a' }[lv] || '#5d6a7a')

// ── 曲线 ──
const interp = (x, a) => {
  if (x == null || !isFinite(x)) return null
  if (x <= a[0][0]) return a[0][1]
  if (x >= a[a.length - 1][0]) return a[a.length - 1][1]
  for (let i = 0; i < a.length - 1; i++) {
    const [x0, y0] = a[i], [x1, y1] = a[i + 1]
    if (x >= x0 && x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)
  }
  return null
}
const interpLog = (x, a) => (x == null || !isFinite(x) || x <= 0) ? null : interp(Math.log2(x), a.map(([v, s]) => [Math.log2(v), s]))

// 陡峭度：把分值离 60 分线的距离按 k 放大/收拢
const shape = (arr, k) => (k === 1 ? arr : arr.map(([x, y]) => [x, Math.max(0, Math.min(100, 60 + (y - 60) * k))]))

// 曲线：每 GiB 显存换到多少 K 上下文（C9）
// 锚点来历：9B Q4 @128K = 128/10.4 = 12.3 K/GiB；35B-A3B @512K 双卡 = 512/36.9 = 13.9
// 越省 KV 的架构（滑动窗口/MoE）在这条曲线上分高
const CURVE_CTX_EFF = [[1, 5], [2, 15], [4, 30], [8, 50], [12, 65], [20, 82], [40, 95], [80, 100]]

const CURVE_TOKENS_PER_TASK = [[8000,100],[16000,92],[32000,82],[48000,74],[96000,52],[160000,32],[300000,15],[1000000,2]]

const CURVES = {
  context: [[8192, 10], [16384, 25], [32768, 45], [65536, 65], [131072, 80], [262144, 92], [524288, 100]],
  accuracy: [[0, 0], [.5, 20], [.7, 40], [.85, 60], [.95, 82], [1, 100]],
  prefill: [[10, 100], [20, 95], [40, 88], [60, 82], [90, 74], [120, 68], [180, 60], [300, 35], [600, 12], [1200, 2]],
  decode: [[2, 4], [5, 10], [10, 30], [20, 55], [40, 78], [60, 88], [100, 96], [200, 100]],
  vramEff: [[1, 10], [2, 20], [4, 35], [8, 50], [16, 65], [32, 82], [64, 95], [128, 100]],
}

// ── 参数档 ──
const BANDS = [
  { min: 0, max: 3, label: '<3B', ceiling: 55, bonus: 0 },
  { min: 3, max: 9, label: '3–9B', ceiling: 82, bonus: .02 },
  { min: 9, max: 27, label: '9–27B', ceiling: 92, bonus: .04 },
  { min: 27, max: 70, label: '27–70B', ceiling: 100, bonus: .07 },
  { min: 70, max: 200, label: '70–200B', ceiling: 100, bonus: .10 },
  { min: 200, max: Infinity, label: '>200B', ceiling: 100, bonus: .12 },
]
const band = (p) => BANDS.find((b) => p >= b.min && p < b.max) || BANDS[BANDS.length - 1]

// ── 场景 ──
const PROFILES = {
  general: { label: '综合通用', cap: { C1: 8, C2: 10, C3: 8, C4: 18, C5: 20, C6: 6, C7: 8, C8: 20 }, eff: { E1: 30, E2: 20, E3: 18, E4: 17, E5: 15 } },
  coding: { label: '编码员工', cap: { C1: 18, C2: 12, C3: 10, C4: 22, C5: 25, C6: 0, C7: 3, C8: 8 }, eff: { E1: 34, E2: 17, E3: 17, E4: 17, E5: 15 } },
  longctx: { label: '长文档/仓库', cap: { C1: 30, C2: 28, C3: 5, C4: 15, C5: 10, C6: 5, C7: 5, C8: 0 }, eff: { E1: 42, E2: 8, E3: 21, E4: 13, E5: 16 } },
  companion: { label: '陪伴/角色', cap: { C1: 10, C2: 8, C3: 5, C4: 10, C5: 0, C6: 5, C7: 30, C8: 30 }, eff: { E1: 17, E2: 38, E3: 17, E4: 13, E5: 15 } },
  budget: { label: '成本优先', cap: { C1: 10, C2: 8, C3: 5, C4: 15, C5: 12, C6: 0, C7: 5, C8: 0 }, eff: { E1: 16, E2: 16, E3: 8, E4: 42, E5: 18 } },
  // ── 新增：上下文优先 ──
  // 设计理由：行业惯例把"加显存"自动配对"换更大模型"，
  // 隐含假设是"上下文够用就行"。如果你的需求是"128K 起步、256K 舒服"，
  // 这个假设不成立 —— 上下文本身就是能力，不该只值 8–30 分。
  ctxfirst: {
    label: '上下文优先',
    cap: { C1: 34, C2: 24, C3: 4, C4: 12, C5: 8, C6: 2, C7: 4, C8: 0 },
    eff: { E1: 28, E2: 12, E3: 28, E4: 12, E5: 20 },
    note: '把上下文深度/保真提到 70 权重，压缩其他；适合"先要能读完，再谈聪明"',
  },
  // ── 新增：上下文+质量并重 ──
  ctxquality: {
    label: '上下文+质量并重',
    cap: { C1: 26, C2: 18, C3: 6, C4: 16, C5: 16, C6: 3, C7: 5, C8: 4 },
    eff: { E1: 25, E2: 17, E3: 25, E4: 17, E5: 16 },
    note: '上下文与任务能力等权，适合"既要读得完，也要做对"的一般工作',
  },
}
const DIMS = {
  C1: { n: '上下文深度', axis: 'cap' }, C2: { n: '上下文保真', axis: 'cap' },
  C3: { n: '结构化输出', axis: 'cap' }, C4: { n: '工具/Agent', axis: 'cap' },
  C5: { n: '真实工程', axis: 'cap' }, C6: { n: '多模态', axis: 'cap' },
  C7: { n: '中文', axis: 'cap' }, C8: { n: '长时稳定', axis: 'cap' },
  E1: { n: '预填充', axis: 'eff' }, E2: { n: '解码速度', axis: 'eff' },
  E3: { n: '上下文性价比', axis: 'eff' }, E4: { n: '单位成本', axis: 'eff' },
  E5: { n: '工具增强效率', axis: 'eff' },
}

const state = { profile: 'general', threshold: 'B', showZero: true, bonusScale: 1, curveScale: 1, sort: 'final', sortDir: -1 }

// ── 门禁 ──
// 两套判据：
//   严格（阈值 A/B）—— 只认本机实测数据，缺一项就是没过
//   宽松（阈值 C/D/E）—— 允许用外部引用或"该架构通常能到"的保守估计，
//                        但必须在表里标出来，且不能声称是本机证据
function gates(m) {
  const strict = state.threshold === 'A' || state.threshold === 'B'

  if (strict) {
    const list = [
      { id: 'G1', pass: m.dataTier === 'measured' || m.dataTier === 'measured-partial' },
      { id: 'G2', pass: (m.measured.contextVerifiedTier || 0) >= 32768 },
      { id: 'G3', pass: m.measured.prefillSecAt60K != null && m.measured.prefillSecAt60K <= 300 },
      { id: 'G4', pass: m.measured.toolCallParse !== false },
    ]
    return { all: list.every((x) => x.pass), list, mode: 'strict' }
  }

  // 宽松模式：只要模型确实存在且能在某档硬件上部署，就允许入场，
  // 但 G2/G3 缺失时标记为"假设满足"，而不是假装测过。
  const ctx = m.measured.contextVerifiedTier
  const pre = m.measured.prefillSecAt60K
  const assumeCtx = m.assumedContext ?? 65536      // 现代模型的保守下限
  const list = [
    { id: 'G1', pass: true, assumed: false },
    { id: 'G2', pass: (ctx ?? assumeCtx) >= 32768, assumed: ctx == null },
    { id: 'G3', pass: true, assumed: pre == null },  // 宽松模式不卡速度门槛
    { id: 'G4', pass: m.assumedToolCall !== false, assumed: m.measured.toolCallParse == null },
  ]
  return { all: list.every((x) => x.pass), list, mode: 'loose' }
}

// ── 证据有效系数：低于阈值一律 0 ──
function evFactor(level) {
  const ti = EV_ORDER.indexOf(state.threshold)
  const li = EV_ORDER.indexOf(level || 'F')
  if (li < 0 || li > ti) return 0
  return EVID[level].f
}

// ── 单维度 ──
function dimValue(m, code) {
  const M = m.measured
  const k = state.curveScale
  switch (code) {
    case 'C1': {
      const v = M.contextVerifiedTier
      if (v == null) {
        // 宽松模式：用 assumedContext（模型卡的标称或社区共识）参与，
        // 但证据等级降到 E（厂商宣称），因为它不是实测
        if (state.threshold === 'A' || state.threshold === 'B') return { raw: null, curve: null, cov: 1, ev: 'F' }
        const a = m.assumedContext
        if (a == null) return { raw: null, curve: null, cov: 1, ev: 'F' }
        return { raw: a, curve: interpLog(a, shape(CURVES.context, k)), cov: 1, ev: 'E', assumed: true }
      }
      return { raw: v, curve: interpLog(v, shape(CURVES.context, k)), cov: 1, ev: m.evidence.context || 'F' }
    }
    case 'C2': {
      const a = M.longCtx
      if (!a || !a.total) return { raw: null, curve: null, cov: 0, ev: 'F' }
      const acc = a.passed / a.total
      const cov = a.total >= 16 ? 1 : a.total >= 8 ? .85 : a.total >= 4 ? .6 : 0
      return { raw: acc, curve: interp(acc, CURVES.accuracy), cov, ev: cov > 0 ? (m.evidence.longCtx || 'F') : 'F' }
    }
    case 'C3': {
      if (M.structuredOutput !== true) return { raw: null, curve: null, cov: 1, ev: 'F' }
      return { raw: 100, curve: 100, cov: 1, ev: m.evidence.structuredOutput || 'F' }
    }
    case 'C4': {
      const a = M.agent
      if (!a || !a.total) return { raw: null, curve: null, cov: 0, ev: 'F' }
      const r = a.passed / a.total
      const cov = a.total >= 6 ? 1 : a.total >= 3 ? .7 : 0
      return { raw: r, curve: interp(r, CURVES.accuracy), cov, ev: cov > 0 ? (m.evidence.agent || 'F') : 'F' }
    }
    case 'C5': return { raw: null, curve: null, cov: 0, ev: 'F' }
    case 'C6': {
      if (M.multimodalVerified !== true) return { raw: null, curve: null, cov: 1, ev: 'F' }
      return { raw: 100, curve: 100, cov: 1, ev: m.evidence.multimodal || 'F' }
    }
    case 'C7': {
      const a = M.chinese
      if (!a || !a.total) return { raw: null, curve: null, cov: 0, ev: 'F' }
      const r = a.passed / a.total
      const cov = a.total >= 5 ? 1 : a.total >= 2 ? .5 : 0
      return { raw: r, curve: interp(r, CURVES.accuracy), cov, ev: cov > 0 ? (m.evidence.chinese || 'F') : 'F' }
    }
    case 'C8': {
      if (!M.longRun || M.longRun.verified !== true) return { raw: null, curve: null, cov: 1, ev: 'F' }
      return { raw: M.longRun.score, curve: M.longRun.score, cov: 1, ev: m.evidence.longRun || 'F' }
    }
    case 'E1': {
      const v = M.prefillSecAt60K
      if (v == null) return { raw: null, curve: null, cov: 1, ev: 'F' }
      return { raw: v, curve: interp(v, shape(CURVES.prefill, 2 - k)), cov: 1, ev: m.evidence.prefill || 'F' }
    }
    case 'E2': {
      let v = M.decodeTps, ev = m.evidence.decode || 'F'
      if (v == null && m.external && m.external.decodeTps != null) { v = m.external.decodeTps; ev = m.external.level || 'D' }
      if (v == null) return { raw: null, curve: null, cov: 1, ev: 'F' }
      return { raw: v, curve: interp(v, shape(CURVES.decode, k)), cov: 1, ev }
    }
    case 'E3': {
      const v = M.vramGiB, c = M.contextVerifiedTier
      if (!v || !c) return { raw: null, curve: null, cov: 1, ev: 'F' }
      const e = (c / 1024) / v
      return { raw: e, curve: interpLog(e, CURVES.vramEff), cov: 1, ev: 'B' }
    }
    case 'E4': return { raw: null, curve: null, cov: 1, ev: 'F' }
    case 'E5': {
      // 每任务 token 消耗：越低越好。当前无实测数据 → 0 分
      const v = M.tokensPerTask
      if (v == null) return { raw: null, curve: null, cov: 0, ev: 'F' }
      return { raw: v, curve: interpLog(v, CURVE_TOKENS_PER_TASK), cov: 1, ev: m.evidence.tooling || 'F' }
    }
    default: return { raw: null, curve: null, cov: 1, ev: 'F' }
  }
}

// ── 评分 ──
function score(m, profileKey) {
  const P = PROFILES[profileKey]
  const g = gates(m)
  const b = band(m.paramsB)
  const dims = {}
  let cw = 0, ct = 0, ew = 0, et = 0

  for (const code of Object.keys(DIMS)) {
    const isCap = DIMS[code].axis === 'cap'
    const w = isCap ? P.cap[code] : P.eff[code]
    if (!w) { dims[code] = { skip: true }; continue }
    const dv = dimValue(m, code)
    const ef = evFactor(dv.ev)
    const sc = dv.curve == null ? 0 : dv.curve * dv.cov * ef
    dims[code] = { ...dv, weight: w, score: sc, evFactor: ef }
    if (isCap) { cw += sc * w; ct += w } else { ew += sc * w; et += w }
  }

  const capRaw = ct ? cw / ct : 0
  const bonusAmt = b.bonus * state.bonusScale
  const cap = Math.min(b.ceiling, capRaw * (1 + bonusAmt))
  const eff = et ? ew / et : 0
  const final = (g.all && m.dataTier !== 'none') ? (cap * .5 + eff * .5) : 0

  let coveredW = 0, totalW = 0
  for (const d of Object.values(dims)) {
    if (d.skip) continue
    totalW += d.weight
    if (d.score > 0) coveredW += d.weight
  }

  return {
    model: m, gates: g, band: b, dims,
    cap: +cap.toFixed(1), eff: +eff.toFixed(1), final: +final.toFixed(1),
    coverage: totalW ? coveredW / totalW : 0, bonusAmt,
  }
}

// ── 渲染 ──
function renderProfiles() {
  const el = document.getElementById('profiles')
  el.innerHTML = ''
  for (const [k, v] of Object.entries(PROFILES)) {
    const b = document.createElement('button')
    b.className = k === state.profile ? 'on' : ''
    b.innerHTML = '<span>' + v.label + '</span><span class="k">' + k + '</span>'
    b.onclick = () => { state.profile = k; renderProfiles(); render() }
    el.appendChild(b)
  }
}

function renderEvScale() {
  const el = document.getElementById('evscale')
  el.innerHTML = ''
  for (const lv of ['A', 'B', 'C', 'D', 'E']) {
    const e = EVID[lv]
    const row = document.createElement('div')
    row.className = 'evrow' + (lv === state.threshold ? ' on' : '')
    row.innerHTML = '<span class="dot" style="background:' + evColor(lv) + '"></span>' +
      '<span class="n">' + lv + ' · ' + e.label + '</span><span class="f">×' + e.f.toFixed(2) + '</span>'
    row.onclick = () => { state.threshold = lv; renderEvScale(); render() }
    el.appendChild(row)
  }
  const ext = DATA.models.filter((m) => m.external).length
  const strict = state.threshold === 'A' || state.threshold === 'B'
  document.getElementById('thr-hint').innerHTML = strict
    ? '当前只接受本机实测。只有 <b>2</b> 个模型能得分，其余按 0 计。'
    : '接受第三方引用后，另有 <b>' + ext + '</b> 个模型会得正分（等级 D，来自别人在不同硬件上的实测）。'
}

function dominantEvidence(r) {
  let best = 'F'
  for (const d of Object.values(r.dims)) {
    if (d.skip || d.evFactor <= 0) continue
    if (EV_ORDER.indexOf(d.ev) < EV_ORDER.indexOf(best)) best = d.ev
  }
  return best
}

function tierTag(t) {
  if (t === 'measured') return '<span class="tag meas">本机实测</span>'
  if (t === 'measured-partial') return '<span class="tag part">部分实测</span>'
  if (t === 'external') return '<span class="tag ext">第三方引用</span>'
  return '<span class="tag no">无数据</span>'
}

function render() {
  document.getElementById('table-title').textContent = PROFILES[state.profile].label
  document.getElementById('hdr-thr').textContent = state.threshold + ' 及以上'
  document.getElementById('hdr-count').textContent = DATA.models.length
  document.getElementById('hdr-ref').textContent = DATA.meta.referenceHardware[0].name
  document.getElementById('foot-n').textContent = DATA.models.length
  document.getElementById('bonus-v').innerHTML = state.bonusScale.toFixed(2) + '&times;'
  document.getElementById('curve-v').textContent = state.curveScale.toFixed(1)

  const rows = DATA.models.map((m) => score(m, state.profile))
  const key = state.sort
  rows.sort((a, b) => {
    let av, bv
    if (key === 'name') { av = a.model.name; bv = b.model.name; return av < bv ? -state.sortDir : av > bv ? state.sortDir : 0 }
    if (key === 'params') { av = a.model.paramsB; bv = b.model.paramsB }
    else if (key === 'coverage') { av = a.coverage; bv = b.coverage }
    else { av = a.final; bv = b.final }
    return (av - bv) * state.sortDir
  })

  const wrap = document.getElementById('tablewrap')
  const shown = rows.filter((r) => state.showZero || r.final > 0)

  if (!shown.length) {
    wrap.innerHTML = '<div class="empty">当前阈值下没有模型能得分。<br>把证据阈值调到 D 可以看第三方引用的模型。</div>'
    return
  }

  const arrow = (k) => key === k ? '<span class="arrow">' + (state.sortDir > 0 ? '▲' : '▼') + '</span>' : ''
  let html = '<table><thead><tr>' +
    '<th>#</th>' +
    '<th data-k="name">模型' + arrow('name') + '</th>' +
    '<th class="num" data-k="params">参数' + arrow('params') + '</th>' +
    '<th class="num" data-k="final">总分' + arrow('final') + '</th>' +
    '<th class="num">能力</th><th class="num">效率</th>' +
    '<th class="num" data-k="coverage">证据' + arrow('coverage') + '</th>' +
    '<th>数据来源</th></tr></thead><tbody>'

  let rank = 0
  for (const r of shown) {
    const eligible = r.final > 0
    if (eligible) rank++
    const m = r.model
    const evLv = eligible ? dominantEvidence(r) : 'F'
    const pct = Math.max(0, Math.min(100, r.final))
    const barColor = pct >= 60 ? '#3fb950' : pct >= 40 ? '#d29922' : '#f85149'
    const note = [m.quant, m.fileGiB + ' GiB'].join(' · ')

    html += '<tr' + (eligible ? '' : ' style="opacity:.46"') + '>' +
      '<td>' + (eligible ? '<span class="rank' + (rank <= 3 ? ' top' : '') + '">' + rank + '</span>' : '—') + '</td>' +
      '<td><div class="mname">' + m.name + '</div><div class="mnote">' + note + (m.note ? ' — ' + m.note : '') + '</div></td>' +
      '<td class="num">' + m.paramsB + 'B' + (m.isMoE ? '<div class="mnote">MoE ' + m.activeB + 'B 激活</div>' : '') + '</td>' +
      '<td class="num"><span class="score">' + (eligible ? r.final : '—') + '</span>' +
        (eligible ? '<div class="sbar"><i style="width:' + pct + '%;background:' + barColor + '"></i></div>' : '') + '</td>' +
      '<td class="num">' + (eligible ? r.cap : '—') + '</td>' +
      '<td class="num">' + (eligible ? r.eff : '—') + '</td>' +
      '<td class="num"><span class="chip ' + evLv + '">' + evLv + '</span>' +
        (eligible ? '<div class="mnote">' + Math.round(r.coverage * 100) + '%</div>' : '') + '</td>' +
      '<td>' + tierTag(m.dataTier) + '</td></tr>'
  }
  html += '</tbody></table>'
  wrap.innerHTML = html

  wrap.querySelectorAll('thead th[data-k]').forEach((th) => {
    th.onclick = () => {
      const k = th.dataset.k
      if (state.sort === k) state.sortDir *= -1
      else { state.sort = k; state.sortDir = k === 'name' ? 1 : -1 }
      render()
    }
  })

  // 结论提示
  const scored = rows.filter((r) => r.final > 0)
  const warn = document.getElementById('warnwrap')
  if (state.threshold === 'A' || state.threshold === 'B') {
    warn.innerHTML = scored.length
      ? '<div class="warnbox"><b>当前只有 ' + scored.length + ' 个模型有本机证据。</b>' +
        '第一名 ' + scored[0].model.name + '（' + scored[0].final + ' 分，证据覆盖 ' + Math.round(scored[0].coverage * 100) + '%）。' +
        '其余 ' + (rows.length - scored.length) + ' 个模型<b>不是分数低，是没有数据</b> —— 显示为「—」而非 0 分。</div>'
      : ''
  } else {
    warn.innerHTML = '<div class="warnbox"><b>已放宽到 ' + state.threshold + ' 级证据。</b>' +
      '表里 ' + scored.length + ' 个模型的分来自第三方实测或跨硬件推算，' +
      '<b>不能与本机实测的分数直接比较</b> —— 它们跑在不同的 GPU / 不同的推理框架上。</div>'
  }
}

// ── 事件 ──
document.getElementById('opt-zero').onchange = (e) => { state.showZero = e.target.checked; render() }
document.getElementById('bonus').oninput = (e) => { state.bonusScale = Number(e.target.value); render() }
document.getElementById('curve').oninput = (e) => { state.curveScale = Number(e.target.value); render() }

// ── 启动 ──
renderProfiles()
renderEvScale()
render()
