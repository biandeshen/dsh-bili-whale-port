/* 角色提示词体系 · 交互层 */
(function () {
  'use strict';
  var D = window.PersonaPromptData;
  var WINDOW = D.WINDOW;

  var state = {
    items: D.defaultItems(),
    examples: JSON.parse(JSON.stringify(D.EXAMPLES)),
    greetings: JSON.parse(JSON.stringify(D.GREETINGS)),
    world: JSON.parse(JSON.stringify(D.WORLD))
  };
  var sel = 'identity';
  var mode = 'chat';
  var triggerText = '';
  var presets = [];

  function est(t) { return D.estimateTokens(t); }
  function msg(id, t, bad) {
    var m = document.getElementById(id);
    if (!m) return;
    m.textContent = t;
    m.className = 'msgl' + (bad ? ' bad' : '');
    setTimeout(function () { if (m.textContent === t) m.textContent = ''; }, 3500);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // ══════ 左列表 ══════
  function renderList() {
    var box = document.getElementById('list');
    box.innerHTML = '';
    var layers = [
      ['identity', '身份 · 她是谁'], ['scene', '场景'], ['voice', '语气示例'],
      ['behavior', '行为 · 流程'], ['constraint', '约束 · 不该做'], ['nudge', '叮嘱 · 后置']
    ];
    var core = 0, cond = 0;
    state.items.forEach(function (x) {
      if (!x.on) return;
      var t = x.id === 'voice' ? est(D.examplesText(state.examples)) : est(x.text);
      if (D.isConditional(x)) cond += t; else core += t;
    });
    document.getElementById('tot').innerHTML =
      '<span>常驻 <b>' + core + '</b></span>' +
      '<span>条件 <b>' + cond + '</b></span>' +
      '<span class="' + (core / WINDOW > 0.3 ? 'warn' : '') + '">占窗口 <b>' + (core / WINDOW * 100).toFixed(2) + '%</b></span>';

    layers.forEach(function (p) {
      var group = state.items.filter(function (x) { return x.layer === p[0]; });
      if (!group.length) return;
      var g = document.createElement('div');
      g.className = 'grp';
      g.textContent = p[1];
      box.appendChild(g);
      group.forEach(function (x) {
        var d = document.createElement('div');
        d.className = 'it' + (x.id === sel ? ' on' : '') + (x.on ? '' : ' off');
        d.setAttribute('data-id', x.id);
        var t = x.id === 'voice' ? est(D.examplesText(state.examples)) : est(x.text);
        var isC = D.isConditional(x);
        var tag = !x.when.length || x.when.indexOf('always') >= 0 ? '常驻'
          : x.when.indexOf('heartbeat') >= 0 ? '她醒来时'
          : x.when.indexOf('chat') >= 0 ? '对话时' : '有空间才送';
        d.innerHTML =
          '<div class="r1"><span class="nm">' + esc(x.name) + '</span>' +
          '<span class="tg ' + (isC ? 'cond' : 'core') + '">' + tag + '</span></div>' +
          '<div class="r2"><span><b>' + t + '</b> tok</span>' +
          '<span>' + (x.pos === 'tail' ? '末尾' : x.pos === 'head' ? '最前' : '身份后') + '</span>' +
          (x.locked ? '<span>锁定</span>' : '') + '</div>' +
          '<div class="bar"><i style="width:' + Math.min(100, t / 20) + '%"></i></div>';
        d.onclick = function () { select(x.id); };
        box.appendChild(d);
      });
    });
  }

  function select(id) {
    sel = id;
    var x = state.items.find(function (y) { return y.id === id; });
    if (!x) return;
    document.getElementById('fName').value = x.name;
    document.getElementById('fLayer').value = x.layer;
    var txt = x.id === 'voice' ? D.examplesText(state.examples) : x.text;
    document.getElementById('fText').value = txt;
    document.getElementById('fTextHint').textContent = x.id === 'voice'
      ? '这一段由「语气示例」页签的问答对自动拼成——改那边才生效'
      : '支持 {{owner}} {{today}} 等变量';
    document.getElementById('fText').readOnly = x.id === 'voice';
    document.getElementById('fPos').value = x.pos;
    document.querySelectorAll('#fWhen .chip').forEach(function (c) {
      c.className = 'chip' + (x.when.indexOf(c.getAttribute('data-w')) >= 0 ? ' ac' : '');
    });
    updateStats();
    renderList();
  }

  function updateStats() {
    var t = document.getElementById('fText').value;
    var tk = est(t);
    document.getElementById('stChars').textContent = t.length;
    document.getElementById('stTok').textContent = tk;
    document.getElementById('stPct').textContent = (tk / WINDOW * 100).toFixed(2) + '%';
  }

  document.getElementById('fText').oninput = updateStats;
  document.querySelectorAll('#fWhen .chip').forEach(function (c) {
    c.onclick = function () {
      var on = c.className.indexOf('ac') >= 0;
      c.className = 'chip' + (on ? '' : ' ac');
    };
  });

  // ══════ 预览 ══════
  function renderPreview() {
    var r = D.compose(state, { mode: mode, triggerText: triggerText });
    var html = '';
    r.segs.forEach(function (s) {
      var cls = s.worldHit ? 'world' : (s.conditional ? 'cond' : 'h');
      html += '<span class="' + cls + '">【' + esc(s.name) + '】</span>\n' +
        '<span class="' + cls + '">' + esc(s.text) + '</span>\n\n';
    });
    if (r.skipped.length) {
      html += '<span class="dim">── 这次不送 ' + r.skipped.length + ' 条：' +
        r.skipped.map(function (x) { return esc(x.name); }).join('、') + ' ──</span>';
    }
    document.getElementById('pvBox').innerHTML = html || '<span class="dim">（全部关掉了）</span>';
    document.getElementById('pvOn').textContent = r.segs.length;
    document.getElementById('pvTok').textContent = r.tokens;
    document.getElementById('pvPct').textContent = r.pct.toFixed(2) + '%';
    document.getElementById('pvWorld').textContent = r.worldHits;
    document.getElementById('modeChat').className = 'chip' + (mode === 'chat' ? ' ac' : '');
    document.getElementById('modeHeart').className = 'chip' + (mode === 'heartbeat' ? ' ac' : '');
    renderBudget(r);
    renderCompare(r);
  }

  document.getElementById('modeChat').onclick = function () { mode = 'chat'; renderPreview(); };
  document.getElementById('modeHeart').onclick = function () { mode = 'heartbeat'; renderPreview(); };
  document.getElementById('pvTrigger').oninput = function () { triggerText = this.value; renderPreview(); };
  document.getElementById('pvCopy').onclick = function () {
    var t = document.getElementById('pvBox').innerText;
    var ta = document.createElement('textarea');
    ta.value = t; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); msg('msg', '已复制 ' + t.length + ' 字符'); }
    catch (e) { msg('msg', '复制失败，可手动选中', true); }
    document.body.removeChild(ta);
  };
  document.getElementById('pvDiff').onclick = function () {
    document.querySelectorAll('.tabs b').forEach(function (x) { x.classList.remove('on'); });
    document.querySelector('.tabs b[data-t="compare"]').classList.add('on');
    document.querySelectorAll('.pane').forEach(function (x) { x.classList.remove('on'); });
    document.getElementById('p-compare').classList.add('on');
  };

  // ══════ 语气示例 ══════
  function renderExamples() {
    var box = document.getElementById('exList');
    box.innerHTML = '';
    state.examples.forEach(function (e, i) {
      var d = document.createElement('div');
      d.className = 'ex' + (e.on ? '' : ' off');
      d.innerHTML =
        '<div class="who"><span>第 ' + (i + 1) + ' 段 · ' + esc(e.title) + '</span>' +
        '<span><span class="chip' + (e.on ? ' ok' : '') + '" data-act="tg">' + (e.on ? '启用' : '已关') + '</span> ' +
        '<span class="chip" data-act="del">删</span></span></div>' +
        '<div class="u">' + esc(e.user) + '</div>' +
        '<div class="a">' + esc(e.char) + '</div>';
      d.querySelector('[data-act="tg"]').onclick = function (ev) {
        ev.stopPropagation(); e.on = !e.on; renderExamples(); renderPreview(); renderList();
      };
      d.querySelector('[data-act="del"]').onclick = function (ev) {
        ev.stopPropagation();
        state.examples = state.examples.filter(function (y) { return y.id !== e.id; });
        renderExamples(); renderPreview(); renderList();
      };
      d.ondblclick = function () { editExample(e); };
      box.appendChild(d);
    });
    var on = state.examples.filter(function (e) { return e.on; }).length;
    document.getElementById('exHint').innerHTML =
      '共 ' + state.examples.length + ' 段，启用 ' + on + ' 段 · 合计 <b>' + est(D.examplesText(state.examples)) + ' token</b>（有空间才送）· <b>双击卡片可编辑</b>';
    document.getElementById('exPreview').textContent = D.examplesText(state.examples) || '（没有启用的示例）';
  }

  function editExample(e) {
    var u = prompt('你说的话：', e.user);
    if (u === null) return;
    var c = prompt('她怎么回：', e.char);
    if (c === null) return;
    e.user = u; e.char = c;
    renderExamples(); renderPreview(); renderList();
  }

  document.getElementById('exAdd').onclick = function () {
    var t = prompt('这一段叫什么（例如「被夸时」）：', '新的一段');
    if (!t) return;
    state.examples.push({ id: 'ex' + Date.now(), title: t, on: true, user: '（在这里写你说的话）', char: '（在这里写她怎么回）' });
    renderExamples(); renderPreview(); renderList();
    msg('msg', '已加一段，双击它改内容');
  };

  // ══════ 开场白 ══════
  function renderGreetings() {
    var box = document.getElementById('gList');
    box.innerHTML = '';
    state.greetings.forEach(function (g, i) {
      var d = document.createElement('div');
      d.className = 'ex' + (g.on ? '' : ' off');
      d.innerHTML =
        '<div class="who"><span>' + (i === 0 ? '主开场白（默认）' : '备用 ' + i) + '</span>' +
        '<span><span class="chip' + (g.on ? ' ok' : '') + '" data-act="tg">' + (g.on ? '启用' : '已关') + '</span> ' +
        '<span class="chip" data-act="del">删</span></span></div>' +
        '<div class="a">' + esc(g.text) + '</div>';
      d.querySelector('[data-act="tg"]').onclick = function (ev) {
        ev.stopPropagation(); g.on = !g.on; renderGreetings();
      };
      d.querySelector('[data-act="del"]').onclick = function (ev) {
        ev.stopPropagation();
        state.greetings = state.greetings.filter(function (y) { return y.id !== g.id; });
        renderGreetings();
      };
      d.ondblclick = function () {
        var v = prompt('改这条开场白：', g.text);
        if (v !== null) { g.text = v; renderGreetings(); }
      };
      box.appendChild(d);
    });
  }

  document.getElementById('gAdd').onclick = function () {
    state.greetings.push({ id: 'g' + Date.now(), on: true, text: '（新开场白，双击改）' });
    renderGreetings();
  };

  // ══════ 世界信息 ══════
  function renderWorld() {
    var box = document.getElementById('wList');
    box.innerHTML = '';
    var hits = D.matchWorld(state.world, document.getElementById('wTest').value);
    var hitIds = hits.map(function (h) { return h.id; });
    state.world.forEach(function (w) {
      var hit = hitIds.indexOf(w.id) >= 0;
      var d = document.createElement('div');
      d.className = 'ex' + (w.on ? '' : ' off');
      if (hit) d.style.borderColor = 'var(--ok)';
      d.innerHTML =
        '<div class="who"><span>' + (hit ? '✅ 命中' : '未命中') + ' · 键：' + esc(w.keys.join(' / ')) + '</span>' +
        '<span><span class="chip' + (w.on ? ' ok' : '') + '" data-act="tg">' + (w.on ? '启用' : '已关') + '</span> ' +
        '<span class="chip" data-act="del">删</span></span></div>' +
        '<div class="a">' + esc(w.text) + '</div>' +
        '<div class="hint">' + est(w.text) + ' token · 命中才送</div>';
      d.querySelector('[data-act="tg"]').onclick = function (ev) {
        ev.stopPropagation(); w.on = !w.on; renderWorld(); renderPreview();
      };
      d.querySelector('[data-act="del"]').onclick = function (ev) {
        ev.stopPropagation();
        state.world = state.world.filter(function (y) { return y.id !== w.id; });
        renderWorld(); renderPreview();
      };
      d.ondblclick = function () {
        var k = prompt('关键词（用逗号分隔）：', w.keys.join(','));
        if (k === null) return;
        var t = prompt('命中后注入的文本：', w.text);
        if (t === null) return;
        w.keys = k.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean);
        w.text = t;
        renderWorld(); renderPreview();
      };
      box.appendChild(d);
    });
    document.getElementById('wTestHint').textContent = hits.length
      ? '命中 ' + hits.length + ' 条，共 ' + hits.reduce(function (s, h) { return s + est(h.text); }, 0) + ' token'
      : '没有命中（这些条目这次都不送）';
  }

  document.getElementById('wTest').oninput = function () {
    triggerText = this.value;
    document.getElementById('pvTrigger').value = this.value;
    renderWorld(); renderPreview();
  };
  document.getElementById('wAdd').onclick = function () {
    var k = prompt('关键词（用逗号分隔）：', '新词');
    if (!k) return;
    state.world.push({
      id: 'w' + Date.now(), on: true,
      keys: k.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean),
      text: '（命中后注入的文本，双击改）'
    });
    renderWorld(); renderPreview();
  };

  // ══════ 后置叮嘱 ══════
  function loadNudge() {
    var n = state.items.find(function (x) { return x.id === 'nudge'; });
    if (!n) return;
    document.getElementById('nudgeText').value = n.text;
    document.getElementById('nudgePos').value = n.pos;
    document.getElementById('nudgeTok').textContent = est(n.text) + ' token · 放在最后优先级最高';
  }
  document.getElementById('nudgeText').oninput = function () {
    document.getElementById('nudgeTok').textContent = est(this.value) + ' token';
  };
  document.getElementById('nudgeSave').onclick = function () {
    var n = state.items.find(function (x) { return x.id === 'nudge'; });
    if (!n) return;
    n.text = document.getElementById('nudgeText').value;
    n.pos = document.getElementById('nudgePos').value;
    renderList(); renderPreview(); loadNudge();
    msg('nudgeMsg', '已保存 · ' + est(n.text) + ' token');
  };

  // ══════ 预算 ══════
  var LAYER_COLOR = {
    identity: '#a78bfa', scene: '#7bc4d8', voice: '#4fb477',
    behavior: '#e8a15c', constraint: '#e05c5c', nudge: '#5b9cf6', world: '#4fb477'
  };
  var LAYER_CN = {
    identity: '身份', scene: '场景', voice: '语气示例', behavior: '行为流程',
    constraint: '约束', nudge: '叮嘱', world: '世界信息'
  };
  function renderBudget(r) {
    var byLayer = {};
    r.segs.forEach(function (s) {
      var t = est(s.text);
      byLayer[s.layer] = (byLayer[s.layer] || 0) + t;
    });
    var total = r.tokens || 1;
    var bar = document.getElementById('budgetBar');
    var leg = document.getElementById('budgetLegend');
    var body = document.getElementById('budgetBody');
    bar.innerHTML = ''; leg.innerHTML = ''; body.innerHTML = '';
    Object.keys(byLayer).sort(function (a, b) { return byLayer[b] - byLayer[a]; }).forEach(function (k) {
      var t = byLayer[k];
      var pct = t / total * 100;
      var col = LAYER_COLOR[k] || '#666';
      var i = document.createElement('i');
      i.style.width = pct + '%'; i.style.background = col;
      i.title = LAYER_CN[k] + ' ' + t + ' token';
      bar.appendChild(i);
      leg.innerHTML += '<span><i style="background:' + col + '"></i>' + LAYER_CN[k] + ' ' + t + '</span>';
      var cond = state.items.filter(function (x) { return x.layer === k; })[0];
      var when = k === 'world' ? '关键词命中' : cond ? (
        !cond.when.length || cond.when.indexOf('always') >= 0 ? '每次' :
        cond.when.indexOf('heartbeat') >= 0 ? '她醒来时' :
        cond.when.indexOf('chat') >= 0 ? '对话时' : '有空间才送') : '—';
      body.innerHTML += '<tr><td><span style="color:' + col + '">●</span> ' + LAYER_CN[k] + '</td><td>' + t +
        '</td><td>' + pct.toFixed(1) + '%</td><td>' + when + '</td></tr>';
    });
    if (!Object.keys(byLayer).length) body.innerHTML = '<tr><td colspan="4" style="color:var(--dm)">没有启用的条目</td></tr>';

    document.getElementById('budget32k').innerHTML =
      '这份提示词占 32k 窗口的 <b>' + (r.tokens / 32768 * 100).toFixed(1) + '%</b>，占 131k 窗口的 <b>' +
      (r.tokens / 131072 * 100).toFixed(2) + '%</b>。' +
      (r.tokens / 32768 > 0.25 ? '<br><span style="color:var(--wa)">⚠ 超过 32k 窗口的四分之一——小模型上她会"记不住对话"</span>' : '');
  }

  // ══════ 体检 ══════
  function renderCheck() {
    var issues = D.detectConflicts(state);
    var box = document.getElementById('issueList');
    box.innerHTML = '';
    var dot = document.getElementById('checkDot');
    dot.style.display = issues.length ? 'inline-block' : 'none';
    if (!issues.length) {
      box.innerHTML = '<div class="issue info"><div class="t">没有发现互相打架的条目</div><div class="m">这不等于"写得完美"——只说明这几条规则之间不矛盾。</div></div>';
      return;
    }
    issues.forEach(function (it) {
      var d = document.createElement('div');
      d.className = 'issue ' + it.level;
      d.innerHTML = '<div class="t">' + esc(it.title) + '</div>' +
        '<div class="m">' + esc(it.detail) + '</div>' +
        '<div class="f">改法：' + esc(it.fix) + '</div>';
      box.appendChild(d);
    });
  }
  document.getElementById('runCheck').onclick = function () { renderCheck(); msg('msg', '已重新体检'); };

  // ══════ 预设 ══════
  function renderPresets() {
    var box = document.getElementById('presetList');
    box.innerHTML = '';
    if (!presets.length) { box.innerHTML = '<div class="hint">还没有保存过预设</div>'; return; }
    presets.forEach(function (p, i) {
      var d = document.createElement('div');
      d.className = 'ex';
      d.innerHTML = '<div class="who"><span>' + esc(p.name) + '</span>' +
        '<span><span class="chip" data-act="load">套用</span> <span class="chip" data-act="del">删</span></span></div>' +
        '<div class="hint">' + new Date(p.at).toLocaleString('zh-CN', { hour12: false }) + ' · ' +
        p.items.length + ' 条目 · ' + p.examples.length + ' 示例</div>';
      d.querySelector('[data-act="load"]').onclick = function () {
        state.items = JSON.parse(JSON.stringify(p.items));
        state.examples = JSON.parse(JSON.stringify(p.examples));
        state.greetings = JSON.parse(JSON.stringify(p.greetings));
        state.world = JSON.parse(JSON.stringify(p.world));
        refreshAll();
        msg('presetMsg', '已套用「' + p.name + '」');
      };
      d.querySelector('[data-act="del"]').onclick = function () {
        presets = presets.filter(function (y) { return y !== p; });
        renderPresets();
      };
      box.appendChild(d);
    });
  }
  document.getElementById('presetSave').onclick = function () {
    var name = document.getElementById('presetName').value.trim();
    if (!name) { msg('presetMsg', '先起个名字', true); return; }
    var exists = presets.find(function (p) { return p.name === name; });
    if (exists && !confirm('已有同名预设，覆盖？')) return;
    if (exists) presets = presets.filter(function (p) { return p.name !== name; });
    presets.push(D.snapshot(state, name));
    document.getElementById('presetName').value = '';
    renderPresets();
    msg('presetMsg', '已保存「' + name + '」');
  };
  document.getElementById('presetExport').onclick = function () {
    document.getElementById('presetIO').value = JSON.stringify({ presets: presets, current: D.snapshot(state, 'current') }, null, 2);
    msg('presetMsg', '已导出到下面的框');
  };
  document.getElementById('presetImport').onclick = function () {
    var raw = document.getElementById('presetIO').value.trim();
    if (!raw) { msg('presetMsg', '框里是空的', true); return; }
    try {
      var j = JSON.parse(raw);
      if (j.presets) presets = presets.concat(j.presets);
      if (j.current) {
        state.items = j.current.items;
        state.examples = j.current.examples;
        state.greetings = j.current.greetings;
        state.world = j.current.world;
        refreshAll();
      }
      renderPresets();
      msg('presetMsg', '导入完成');
    } catch (e) {
      msg('presetMsg', '不是合法 JSON：' + String(e.message).slice(0, 50), true);
    }
  };

  // ══════ 改前 vs 改后 ══════
  function renderCompare(r) {
    var oldTok = est(D.CONSTITUTION) + est(D.ORIENTATION);
    document.getElementById('cmpOld').textContent =
      '【我的宪法】' + est(D.CONSTITUTION) + ' tok\n  我是谁 / 我绝不会 / 我的记忆观\n\n' +
      '【这一轮怎么做】' + est(D.ORIENTATION) + ' tok\n  10 步作业单（每轮都送）\n\n' +
      '【能力包前缀】代码生成\n  当前场值与心情\n\n' +
      '── 没有 ──\n✗ 示例对话\n✗ 备用开场白\n✗ 后置叮嘱\n✗ 语气禁忌\n✗ 世界信息';
    var newTok = r.tokens;
    document.getElementById('cmpNewTok').textContent = newTok;
    document.getElementById('cmpNew').textContent = r.segs.map(function (s) {
      return '【' + s.name + '】' + est(s.text) + ' tok' + (s.conditional ? '（条件）' : '');
    }).join('\n') + '\n\n── 新增 ──\n✓ 示例对话\n✓ 备用开场白\n✓ 后置叮嘱\n✓ 语气禁忌\n✓ 世界信息';
    document.getElementById('cmpSave').textContent = oldTok + ' → ' + newTok;
    document.getElementById('cmpPct').textContent = '省 ' + Math.round((1 - newTok / oldTok) * 100) + '%';
  }

  // ══════ 操作 ══════
  document.getElementById('btnSave').onclick = function () {
    var x = state.items.find(function (y) { return y.id === sel; });
    if (!x) return;
    x.name = document.getElementById('fName').value.trim() || x.name;
    x.layer = document.getElementById('fLayer').value;
    if (x.id !== 'voice') x.text = document.getElementById('fText').value;
    x.pos = document.getElementById('fPos').value;
    x.when = [];
    document.querySelectorAll('#fWhen .chip.ac').forEach(function (c) { x.when.push(c.getAttribute('data-w')); });
    if (!x.when.length) x.when = ['always'];
    refreshAll();
    msg('msg', '已保存「' + x.name + '」');
  };
  document.getElementById('btnRevert').onclick = function () { select(sel); msg('msg', '已撤销'); };
  document.getElementById('btnToggle').onclick = function () {
    var x = state.items.find(function (y) { return y.id === sel; });
    if (!x) return;
    x.on = !x.on;
    refreshAll(); select(sel);
    msg('msg', x.on ? '已开启「' + x.name + '」' : '已关掉「' + x.name + '」');
  };
  document.getElementById('btnDel').onclick = function () {
    var x = state.items.find(function (y) { return y.id === sel; });
    if (!x) return;
    if (x.locked) { msg('msg', '「' + x.name + '」是身份正本，不能删——可以改内容', true); return; }
    state.items = state.items.filter(function (y) { return y.id !== sel; });
    sel = state.items[0].id;
    refreshAll(); select(sel);
    msg('msg', '已删除');
  };
  document.getElementById('btnNew').onclick = function () {
    var id = 'new' + Date.now();
    state.items.push({
      id: id, name: '新条目', layer: 'scene', when: ['always'], pos: 'afterIdentity',
      on: true, text: ''
    });
    refreshAll(); select(id);
    document.getElementById('fName').focus();
    msg('msg', '新条目已建，改完点「保存」');
  };

  // ══════ 页签 ══════
  document.getElementById('tabs').onclick = function (e) {
    var t = e.target;
    if (!t.getAttribute || !t.getAttribute('data-t')) return;
    document.querySelectorAll('.tabs b').forEach(function (x) { x.classList.remove('on'); });
    t.classList.add('on');
    document.querySelectorAll('.pane').forEach(function (x) { x.classList.remove('on'); });
    var p = document.getElementById('p-' + t.getAttribute('data-t'));
    if (p) p.classList.add('on');
    if (t.getAttribute('data-t') === 'check') renderCheck();
  };

  function refreshAll() {
    renderList(); renderPreview(); renderExamples(); renderGreetings(); renderWorld(); loadNudge();
  }

  refreshAll();
  select('identity');
  renderPresets();
  renderCheck();

  window.__proto = { state: state, D: D, get mode() { return mode; } };
})();
