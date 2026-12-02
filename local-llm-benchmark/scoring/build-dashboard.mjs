/**
 * 生成 BMS 评分台（单文件 HTML，数据内嵌，双击即开）。
 *
 *   node local-llm-benchmark/scoring/build-dashboard.mjs
 *   → scoring/bms-dashboard.html
 */
import fs from 'node:fs'
import path from 'node:path'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const market = JSON.parse(fs.readFileSync(path.join(HERE, 'models-market.json'), 'utf8'))

const CSS = fs.readFileSync(path.join(HERE, 'dashboard.css'), 'utf8')
const APP = fs.readFileSync(path.join(HERE, 'dashboard.app.js'), 'utf8')

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>BMS 评分台 · 本地大模型</title>
<style>
${CSS}
</style>
</head>
<body>
<header>
  <h1>BMS 评分台 &middot; 本地可部署大模型</h1>
  <div class="sub">基准分 <b id="hdr-ref">—</b> &middot; 共 <b id="hdr-count">—</b> 个模型 &middot; 证据阈值 <b id="hdr-thr">—</b></div>
</header>
<main>
  <aside>
    <div class="grp">
      <label>使用场景</label>
      <div class="profiles" id="profiles"></div>
      <div class="hint">同一份数据，不同用途排出不同分。</div>
    </div>
    <div class="grp">
      <label>证据信任阈值</label>
      <div class="evscale" id="evscale"></div>
      <div class="hint" id="thr-hint"></div>
    </div>
    <div class="grp">
      <label>显示</label>
      <div class="row"><input type="checkbox" id="opt-zero" checked><label for="opt-zero" class="cb">显示未得分模型</label></div>
    </div>
    <div class="grp">
      <label>参数加成强度</label>
      <div class="row">
        <input type="range" id="bonus" min="0" max="2" step="0.25" value="1">
        <span class="v" id="bonus-v">1.00&times;</span>
      </div>
      <div class="hint">1.00&times; = 默认（上限 +12%）。0 = 完全不计参数量优势。</div>
    </div>
    <div class="grp">
      <label>曲线陡峭度</label>
      <div class="row">
        <input type="range" id="curve" min="0.5" max="1.5" step="0.1" value="1">
        <span class="v" id="curve-v">1.0</span>
      </div>
      <div class="hint">仅用于敏感性测试：分值离 60 分线的距离放大或收拢。</div>
    </div>
  </aside>
  <section>
    <div class="bar">
      <h2 id="table-title">综合通用</h2>
      <div class="legend">
        <span><i style="background:#3fb950"></i>本机实测</span>
        <span><i style="background:#d29922"></i>第三方引用</span>
        <span><i style="background:#5d6a7a"></i>无数据</span>
      </div>
    </div>
    <div id="tablewrap"></div>
    <div id="warnwrap"></div>
  </section>
</main>
<footer>
  <b>这套分数不能当「模型好坏结论」。</b>列出 <span id="foot-n">—</span> 个模型，其中本机实测的只有 3 个；
  其余按 F = 0 分计。把阈值调到 D 会看到更多模型出现分数，但那来自第三方实测或推算，不是本机证据。
  <br>评分规则见 <code>scoring/BMS-v1.md</code>；每条曲线锚点都可改（改 <code>bms-core.mjs</code> 后重跑 build-market + build-dashboard）。
</footer>
<script>
const DATA = ${JSON.stringify(market)};
${APP}
</script>
</body>
</html>
`

const out = path.join(HERE, 'bms-dashboard.html')
fs.writeFileSync(out, html)
console.log(`已生成 ${out}`)
console.log(`  大小 ${(fs.statSync(out).size / 1024).toFixed(1)} KB · 模型 ${market.models.length} 个`)
