/* 控制台原型交互：导航 + 时间轴（三视图 / 衰减折叠 / 展开细节） */
(function () {
  // ── 导航 ──
  var navLinks = document.querySelectorAll('.nav a');
  for (var i = 0; i < navLinks.length; i++) {
    navLinks[i].onclick = function () {
      var all = document.querySelectorAll('.nav a');
      for (var j = 0; j < all.length; j++) all[j].classList.remove('on');
      this.classList.add('on');
      var views = document.querySelectorAll('.v');
      for (var k = 0; k < views.length; k++) views[k].classList.remove('on');
      var el = document.getElementById('v-' + this.getAttribute('data-v'));
      if (el) el.classList.add('on');
    };
  }

  // ── 时间轴数据（形状取自真实账本） ──
  var SRC = {
    watchedVideo: '看视频', watchedKeep: '看后收了', decay: '自然衰减',
    inbound: '有人来信', action: '她自己行动', draftApproved: '稿子放行',
    trafficPaused: '风控熔断', rest: '歇了一会儿'
  };
  var FIELD = {
    energy: '体力', stimulation: '刺激', connection: '想念', social: '社交',
    curiosity: '好奇', creativity: '创作', mood: '心情'
  };
  var NODES = [
    { t: '09:12', kind: 'action', src: 'action', what: '她记下一件事：看点轻松的', why: [{ f: 'stimulation', from: 0.42, to: 0.61 }], tokens: 32000, result: null, detail: 'note：翻到了推荐里一条没见过的。' },
    { t: '10:05', kind: 'watch', src: 'watchedVideo', what: '她看了一条视频', why: [{ f: 'stimulation', from: 0.4657, to: 0.5857 }, { f: 'mood', from: 0.2282, to: 0.2782 }], tokens: 41000, result: '收下了', detail: '拼图 3 张，帧 12 个。' },
    { t: '10:47', kind: 'decay', src: 'decay', what: '时间流逝，场值自然下降', why: [{ f: 'curiosity', from: 0.9162, to: 0.8675 }], tokens: 0, result: null, detail: null },
    { t: '11:30', kind: 'inbound', src: 'inbound', what: '有人给她来信了', why: [{ f: 'connection', from: 0.4183, to: 0.4883 }], tokens: 18000, result: null, detail: '私信 1 条，未回。' },
    { t: '12:20', kind: 'decay', src: 'decay', what: '时间流逝，场值自然下降', why: [{ f: 'stimulation', from: 0.5857, to: 0.54 }], tokens: 0, result: null, detail: null },
    { t: '13:05', kind: 'draft', src: 'draftApproved', what: '主人放行了她的稿子', why: [{ f: 'creativity', from: 0.404, to: 0.52 }], tokens: 0, result: '已发到 B 站', detail: '动态正文 86 字。' },
    { t: '14:30', kind: 'watch', src: 'watchedVideo', what: '她又看了一条', why: [{ f: 'stimulation', from: 0.54, to: 0.69 }], tokens: 52000, result: '没判断出来', detail: '拼图 2 张，画面几乎没变。' },
    { t: '15:52', kind: 'traffic', src: 'trafficPaused', what: '风控熔断，对外动作停了', why: [], tokens: 0, result: '等 30 分钟', detail: 'B 站侧返回 412。' },
    { t: '16:20', kind: 'rest', src: 'rest', what: '她歇了一会儿', why: [{ f: 'energy', from: 0.31, to: 0.48 }], tokens: 0, result: null, detail: null }
  ];

  var state = { view: 'timeline', decay: false };

  function delta(d) {
    var v = d.to - d.from;
    var cls = v >= 0 ? 'u' : 'dn';
    var sign = v >= 0 ? '↑' : '↓';
    return '<span class="dl">' + (FIELD[d.f] || d.f) + ' ' + d.from.toFixed(2) +
      ' <span class="' + cls + '">' + sign + d.to.toFixed(2) + '</span></span>';
  }

  function nodeClass(n) {
    if (n.kind === 'traffic') return 'bd';
    if (n.kind === 'inbound') return 'wa';
    if (n.kind === 'draft') return 'ok';
    if (n.tokens >= 40000) return 'co';
    return '';
  }

  function nodeEl(n) {
    var el = document.createElement('div');
    el.className = 'nd ' + nodeClass(n);
    var why = n.why.length ? n.why.map(delta).join('　') : '<span style="color:var(--dm)">（没有场值变化）</span>';
    var tok = n.tokens ? '<span style="color:var(--co)">' + Math.round(n.tokens / 1000) + 'k token</span>' : '';
    var res = n.result ? '<span style="color:var(--wa)">→ ' + n.result + '</span>' : '';
    var html = '<div class="nc"><div class="r"><span class="t">' + n.t + '</span>' +
      '<span class="w">' + n.what + '</span>' +
      '<span class="chip">' + (SRC[n.src] || n.src) + '</span></div>' +
      '<div class="r2">' + why + tok + res + '</div>';
    if (n.detail) {
      html += '<details class="adv" style="margin-top:6px;padding:6px 9px"><summary style="font-size:11.5px">看细节</summary>' +
        '<div style="margin-top:6px;font-size:12px;color:var(--mu)">' + n.detail + '</div></details>';
    }
    html += '</div>';
    el.innerHTML = html;
    return el;
  }

  function render() {
    var root = document.getElementById('tl');
    if (!root) return;
    root.innerHTML = '';

    // 连续衰减折叠
    var list = [];
    var run = [];
    function flush() {
      if (!run.length) return;
      if (state.decay) { for (var i = 0; i < run.length; i++) list.push(run[i]); }
      else list.push({ _fold: true, n: run.length, items: run.slice() });
      run = [];
    }
    for (var i = 0; i < NODES.length; i++) {
      if (NODES[i].kind === 'decay') { run.push(NODES[i]); continue; }
      flush();
      list.push(NODES[i]);
    }
    flush();

    // 视图过滤
    if (state.view === 'cost') {
      var only = [];
      for (var a = 0; a < list.length; a++) {
        if (!list[a]._fold && (list[a].tokens || 0) > 0) only.push(list[a]);
      }
      list = only;
    }

    if (state.view === 'kind') {
      var groups = {};
      var order = [];
      for (var b = 0; b < list.length; b++) {
        var n = list[b];
        if (n._fold) continue;
        var k = SRC[n.src] || n.src;
        if (!groups[k]) { groups[k] = []; order.push(k); }
        groups[k].push(n);
      }
      var hint = document.createElement('div');
      hint.className = 'd';
      hint.textContent = '按类型视图：把同来源的节点摞在一起比较。';
      root.appendChild(hint);
      for (var g = 0; g < order.length; g++) {
        var key = order[g];
        var arr = groups[key];
        var sum = 0;
        for (var c = 0; c < arr.length; c++) sum += arr[c].tokens || 0;
        var head = document.createElement('div');
        head.style.cssText = 'font-size:12px;color:var(--mu);margin:8px 0 5px';
        head.textContent = key + ' · ' + arr.length + ' 次 · 共 ' + Math.round(sum / 1000) + 'k token';
        root.appendChild(head);
        var box = document.createElement('div');
        box.className = 'tlgroup';
        box.style.cssText = 'position:relative;padding-left:22px';
        for (var d = 0; d < arr.length; d++) box.appendChild(nodeEl(arr[d]));
        root.appendChild(box);
      }
      return;
    }

    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'd';
      empty.style.cssText = 'padding:14px;text-align:center;border:1px dashed var(--ln2);border-radius:8px';
      empty.textContent = '这一组里还没有记录。没有就是没有——不拿 0 装成正常。';
      root.appendChild(empty);
      return;
    }

    for (var e = 0; e < list.length; e++) {
      var nd = list[e];
      if (nd._fold) {
        var f = document.createElement('div');
        f.className = 'fd';
        f.innerHTML = '<span>⋯ 中间有 ' + nd.n + ' 次自然衰减（场值随时间下降）</span><span>展开看看</span>';
        var body = document.createElement('div');
        body.style.cssText = 'display:none;padding:4px 0 8px 14px;font-size:11px;color:var(--dm);font-family:Consolas,monospace';
        var lines = [];
        for (var h = 0; h < nd.items.length; h++) {
          var it = nd.items[h];
          var parts = [];
          for (var q = 0; q < it.why.length; q++) {
            var w = it.why[q];
            parts.push((FIELD[w.f] || w.f) + ' ' + w.from.toFixed(2) + '→' + w.to.toFixed(2));
          }
          lines.push(it.t + '　' + parts.join('，'));
        }
        body.innerHTML = lines.join('<br>');
        f.onclick = function () {
          var b = this.nextElementSibling;
          var open = b.style.display === 'block';
          b.style.display = open ? 'none' : 'block';
          this.lastChild.textContent = open ? '展开看看' : '收起';
        };
        root.appendChild(f);
        root.appendChild(body);
      } else {
        root.appendChild(nodeEl(nd));
      }
    }
  }

  // 视图切换
  var seg = document.getElementById('obsSeg');
  if (seg) {
    seg.onclick = function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute || !t.getAttribute('data-o')) return;
      var bs = seg.querySelectorAll('b');
      for (var i = 0; i < bs.length; i++) bs[i].classList.remove('on');
      t.classList.add('on');
      state.view = t.getAttribute('data-o');
      render();
    };
  }

  // 衰减开关
  var tg = document.getElementById('togDecay');
  if (tg) {
    tg.onclick = function () {
      state.decay = !state.decay;
      this.textContent = state.decay ? '隐藏自然衰减' : '显示自然衰减';
      this.className = state.decay ? 'chip ac' : 'chip';
      render();
    };
  }

  render();
})();
