/* 提示词产品级重设计原型
 * 真实接口形状取自 cap-media-studio/src/image-prompt.ts 的 PromptSelection / listParts / composeFromSelection
 * 与 prompt-layers.ts 的三层覆盖。真实段落文字取自 assets/prompts/*.txt。
 */
(function () {
  'use strict';

  // ── 真实资产（取自 assets/prompts/，逐字誊自文件） ──
  var STYLE_HEADER = '竖版插画，日系赛璐璐平涂风格，粗描边线稿，上色干净简洁。';
  var CHAR_TEXT = '鲸鱼娘，深蓝色长发，发梢带一点海蓝渐变。头顶有一对小小的鲸鱼鳍状发饰，不是猫耳也不是兔耳。深蓝色眼睛，眼底有细小的光点。\n穿着宽大的米白色针织衫，袖口卷到手腕。下身是深色短裙。光脚或穿白袜。\n体型纤细，脸颊偏圆。表情通常很平静，偶尔有点困。';
  var FORM_CHIBI = '2.5 头身，Q 版比例。头大身小，四肢短。保持面部特征不变。';
  var NEG_TEXT = '猫耳、兔耳、兽耳、暖色调、橙红配色、浓妆、夸张表情、写实照片风';

  var SCENES = [
    { id: '01-night-a', name: '深夜A', text: '深夜，海边的小屋。窗外是深蓝色的夜，远处的海面反着月光。' },
    { id: '02-rain-a', name: '雨声A', text: '深夜，下着雨。雨声很密，玻璃上有水痕。屋里只开了一盏小灯。' },
    { id: '03-headphone-a', name: '耳机A', text: '深夜，她戴着耳机。耳机线垂在肩上，桌上的屏幕还亮着。' },
    { id: '04-goodnight-a', name: '晚安A', text: '深夜，准备睡了。被子拉到肩膀，眼睛已经有点睁不开。' },
    { id: '05-night-b', name: '深夜B', text: '清晨前的海边，天还没亮。海面很暗，风有点凉。' },
    { id: '06-rain-b', name: '雨声B', text: '午后下雨。窗外的雨把世界洗成一片灰蓝。' },
    { id: '07-headphone-b', name: '耳机B', text: '午后，她戴着耳机在窗边，光从侧面照进来。' },
    { id: '08-goodnight-b', name: '晚安B', text: '午后小睡。趴在桌上，脸枕在手臂上。' }
  ];

  var TOKEN_CAP = 131072; // 本地 lmstudio 窗口

  // ── 条目库（初值 = 现在代码里写死的五段 + 场景） ──
  var items = [
    { id: 'style', name: '风格头', role: 'system', text: STYLE_HEADER, on: true, pinned: true, pos: 'relative', order: 10, trig: [] },
    { id: 'form', name: '形态档 · chibi', role: 'system', text: FORM_CHIBI, on: true, pinned: false, pos: 'relative', order: 20, trig: [] },
    { id: 'character', name: '形象正本', role: 'system', text: CHAR_TEXT, on: true, pinned: true, pos: 'relative', order: 30, trig: [] },
    { id: 'scene', name: '场景 · 深夜A', role: 'user', text: SCENES[0].text, on: true, pinned: false, pos: 'relative', order: 40, trig: [] },
    { id: 'negative', name: '负面', role: 'system', text: '补充要求：避免出现 ' + NEG_TEXT + '。', on: true, pinned: true, pos: 'end', order: 90, trig: [] }
  ];
  var sel = { id: 'style' };
  var editing = null;
  var lastPrompt = '';

  // ── token 估算（与后端一致：CJK=1，其余 4 字符=1） ──
  function estimateTokens(text) {
    if (!text) return 0;
    var cjk = 0, other = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if ((c >= 0x3400 && c <= 0x9FFF) || (c >= 0x3040 && c <= 0x30FF) || (c >= 0xFF00 && c <= 0xFFEF)) cjk++;
      else other++;
    }
    return cjk + Math.ceil(other / 4);
  }

  // ── 拼装（与 composeFromSelection 同形） ──
  function compose() {
    var active = items.filter(function (x) { return x.on; });
    var head = active.filter(function (x) { return x.pos === 'relative' && (x.id === 'style' || x.id === 'form'); })
      .sort(function (a, b) { return a.order - b.order; });
    var body = active.filter(function (x) { return x.pos === 'relative' && x.id !== 'style' && x.id !== 'form'; })
      .sort(function (a, b) { return a.order - b.order; });
    var tail = active.filter(function (x) { return x.pos === 'end'; }).sort(function (a, b) { return a.order - b.order; });
    var parts = [];
    if (head.length) parts.push(head.map(function (x) { return x.text; }).join('\n'));
    if (body.length) parts.push(body.map(function (x) { return x.text; }).join('\n\n'));
    if (tail.length) parts.push(tail.map(function (x) { return x.text; }).join('\n\n'));
    return parts.join('\n\n');
  }

  // ── 左侧列表 ──
  function renderList() {
    var box = document.getElementById('list');
    box.innerHTML = '';
    var sorted = items.slice().sort(function (a, b) {
      if (a.pos !== b.pos) return a.pos === 'end' ? 1 : -1;
      return a.order - b.order;
    });
    sorted.forEach(function (x) {
      var d = document.createElement('div');
      d.className = 'item' + (x.id === sel.id ? ' on' : '') + (x.on ? '' : ' off');
      d.draggable = !x.pinned;
      d.setAttribute('data-id', x.id);
      var roleCls = x.role === 'system' ? 'sys' : x.role === 'user' ? 'usr' : 'ast';
      var roleCn = x.role === 'system' ? 'SYS' : x.role === 'user' ? 'USR' : 'AST';
      d.innerHTML =
        '<div class="it">' +
        '<span class="grip">' + (x.pinned ? '🔒' : '⠿') + '</span>' +
        '<span class="nm">' + esc(x.name) + '</span>' +
        '<span class="badge ' + roleCls + '">' + roleCn + '</span>' +
        '</div>' +
        '<div class="im"><div class="meta">' +
        '<span><b>顺序</b> ' + x.order + '</span>' +
        '<span><b>' + (x.pos === 'end' ? '末尾' : '顺序') + '</b></span>' +
        '<span><b>' + estimateTokens(x.text) + '</b> tok</span>' +
        (x.pinned ? '<span class="pin">锁定</span>' : '') +
        '</div></div>';
      d.onclick = function () { selectItem(x.id); };
      // 拖动
      d.ondragstart = function (e) { d.classList.add('drag'); e.dataTransfer.setData('text/plain', x.id); };
      d.ondragend = function () { d.classList.remove('drag'); };
      d.ondragover = function (e) { e.preventDefault(); d.classList.add('over'); };
      d.ondragleave = function () { d.classList.remove('over'); };
      d.ondrop = function (e) {
        e.preventDefault(); d.classList.remove('over');
        var from = e.dataTransfer.getData('text/plain');
        if (!from || from === x.id) return;
        reorder(from, x.id);
      };
      box.appendChild(d);
    });
  }

  function reorder(fromId, toId) {
    var from = items.find(function (x) { return x.id === fromId; });
    if (!from || from.pinned) { msg('锁定的条目不能拖动（SillyTavern 同：Pinned 只能关不能移）'); return; }
    var sorted = items.slice().sort(function (a, b) { return a.order - b.order; });
    var fi = sorted.indexOf(from), ti = sorted.indexOf(items.find(function (x) { return x.id === toId; }));
    sorted.splice(fi, 1); sorted.splice(ti, 0, from);
    sorted.forEach(function (x, i) { x.order = (i + 1) * 10; });
    renderList(); renderPreview(); msg('已调整顺序');
  }

  function selectItem(id) {
    var x = items.find(function (y) { return y.id === id; });
    if (!x) return;
    sel.id = id; editing = null;
    document.getElementById('fName').value = x.name;
    document.getElementById('fRole').value = x.role;
    document.getElementById('fText').value = x.text;
    document.getElementById('fOrder').value = x.order;
    document.getElementById('fPos').value = x.pos;
    document.querySelectorAll('#fTriggers .chip').forEach(function (c) {
      c.className = 'chip' + (x.trig.indexOf(c.getAttribute('data-tg')) >= 0 ? ' ac' : '');
    });
    updateStats();
    renderList();
  }

  function updateStats() {
    var t = document.getElementById('fText').value;
    var tok = estimateTokens(t);
    document.getElementById('stChars').textContent = t.length;
    document.getElementById('stTok').textContent = tok;
    document.getElementById('stPct').textContent = (tok / TOKEN_CAP * 100).toFixed(2) + '%';
  }

  // 触发条件多选
  document.querySelectorAll('#fTriggers .chip').forEach(function (c) {
    c.onclick = function () {
      var on = c.className.indexOf('ac') >= 0;
      c.className = 'chip' + (on ? '' : ' ac');
      msg(on ? '这一条不再受此用途限制' : '已限定：只在这个用途里送');
    };
  });

  document.getElementById('fText').oninput = updateStats;
  document.getElementById('fPos').onchange = function () {
    document.getElementById('fDepth').disabled = this.value !== 'inchat';
  };

  // ── 预览 ──
  function renderPreview() {
    var on = items.filter(function (x) { return x.on; });
    var p = compose();
    lastPrompt = p;
    var tok = estimateTokens(p);
    var box = document.getElementById('pvBox');
    // 分段高亮
    var html = '';
    var sorted = items.slice().filter(function (x) { return true; }).sort(function (a, b) {
      if (a.pos !== b.pos) return a.pos === 'end' ? 1 : -1;
      return a.order - b.order;
    });
    sorted.forEach(function (x) {
      html += '<span class="' + (x.on ? 'seg-hi' : 'seg-dim') + '">' + esc(x.text) + '</span>\n';
    });
    box.innerHTML = html || '<span style="color:var(--dm)">（全关了，什么都不会送出去）</span>';
    document.getElementById('pvOn').textContent = on.length;
    document.getElementById('pvTotal').textContent = items.length;
    document.getElementById('pvTok').textContent = tok + ' token';
    document.getElementById('pvPct').textContent = '占窗口 ' + (tok / TOKEN_CAP * 100).toFixed(2) + '%';
  }

  // ── 模板：变体 / 通配符 / 加权 ──
  var wildcards = {
    season: ['梅雨季', '台风天', '初雪', '夏末'],
    light: ['暖黄的台灯', '屏幕的冷光', '窗外的月光'],
    sound: ['雨声很密', '只有风扇的声音', '远处有轮船的汽笛']
  };

  function renderWildcards() {
    var box = document.getElementById('wcList');
    box.innerHTML = '';
    Object.keys(wildcards).forEach(function (k) {
      var d = document.createElement('div');
      d.className = 'varrow';
      d.innerHTML = '<span class="vn">__' + k + '__</span><span class="vv">' + esc(wildcards[k].join(' | ')) + '</span>' +
        '<button class="btn sm" data-wc="' + k + '">改</button>';
      d.querySelector('button').onclick = function () {
        var v = prompt('改词库 __' + k + '__（用 | 分隔）：', wildcards[k].join('|'));
        if (v) { wildcards[k] = v.split('|').map(function (s) { return s.trim(); }).filter(Boolean); renderWildcards(); }
      };
      box.appendChild(d);
    });
  }

  function expand(tpl, seed) {
    var rnd = mulberry(seed);
    var out = tpl;
    // 加权 {3::雨声|1::雨夜}：每个选项各自带权重，没写权重的按 1 计
    out = out.replace(/\{([^{}]*::[^{}]*)\}/g, function (_, body) {
      var opts = body.split('|');
      var bag = [];
      opts.forEach(function (o) {
        var m = o.match(/^(\d+)::(.+)$/);
        if (m) { for (var i = 0; i < +m[1]; i++) bag.push(m[2]); }
        else { bag.push(o); }
      });
      return bag[Math.floor(rnd() * bag.length)];
    });
    // 普通变体 {a|b|c}
    out = out.replace(/\{([^{}]+)\}/g, function (_, body) {
      var opts = body.split('|');
      return opts[Math.floor(rnd() * opts.length)];
    });
    // 通配符 __name__
    out = out.replace(/__([a-zA-Z0-9_]+)__/g, function (_, name) {
      var arr = wildcards[name];
      if (!arr || !arr.length) return '__' + name + '__';
      return arr[Math.floor(rnd() * arr.length)];
    });
    return out;
  }

  function countCombos(tpl) {
    var n = 1;
    tpl.replace(/\{([^{}]*)\}/g, function (_, body) {
      var opts = body.split('|').filter(function (s) { return s.length; });
      if (opts.length > 1) n *= opts.length;
      return '';
    });
    return n;
  }

  function mulberry(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  document.getElementById('tplRoll').onclick = function () {
    var tpl = document.getElementById('tplIn').value;
    var out = expand(tpl, Date.now() % 100000);
    document.getElementById('tplOut').textContent = out;
    document.getElementById('tplCombo').textContent = '理论组合：' + countCombos(tpl) + ' 种';
  };
  document.getElementById('tplRoll5').onclick = function () {
    var tpl = document.getElementById('tplIn').value;
    var lines = [];
    for (var i = 1; i <= 5; i++) lines.push((i) + '. ' + expand(tpl, i * 7919));
    document.getElementById('tplOut').textContent = lines.join('\n\n');
  };
  document.getElementById('wcAdd').onclick = function () {
    var name = prompt('新词库名（英文，模板里写 __名字__）：');
    if (!name) return;
    if (!/^[a-zA-Z0-9_]+$/.test(name)) { msg('词库名只能是英文字母数字下划线', true); return; }
    wildcards[name] = ['示例1', '示例2'];
    renderWildcards();
  };

  // ── 保存/工具 ──
  function msg(t, bad) {
    var m = document.getElementById('msg');
    m.textContent = t;
    m.className = 'msgl' + (bad ? ' bad' : '');
    setTimeout(function () { if (m.textContent === t) m.textContent = ''; }, 3500);
  }

  document.getElementById('btnSave').onclick = function () {
    var x = items.find(function (y) { return y.id === sel.id; });
    if (!x) return;
    x.name = document.getElementById('fName').value.trim() || x.name;
    x.role = document.getElementById('fRole').value;
    x.text = document.getElementById('fText').value;
    x.order = Number(document.getElementById('fOrder').value) || 100;
    x.pos = document.getElementById('fPos').value;
    x.trig = [];
    document.querySelectorAll('#fTriggers .chip.ac').forEach(function (c) { x.trig.push(c.getAttribute('data-tg')); });
    renderList(); renderPreview();
    msg('已保存「' + x.name + '」');
  };

  document.getElementById('btnRevert').onclick = function () { selectItem(sel.id); msg('已撤销未保存的改动'); };

  document.getElementById('btnDup').onclick = function () {
    var x = items.find(function (y) { return y.id === sel.id; });
    if (!x) return;
    var copy = JSON.parse(JSON.stringify(x));
    copy.id = x.id + '-copy-' + Date.now();
    copy.name = x.name + ' 副本';
    copy.pinned = false;
    copy.order = x.order + 5;
    items.push(copy);
    renderList(); renderPreview(); selectItem(copy.id);
    msg('已复制为「' + copy.name + '」');
  };

  document.getElementById('btnDel').onclick = function () {
    var x = items.find(function (y) { return y.id === sel.id; });
    if (!x) return;
    if (x.pinned) { msg('锁定条目不能删，只能关掉（SillyTavern 同）', true); return; }
    items = items.filter(function (y) { return y.id !== sel.id; });
    sel.id = items[0].id;
    renderList(); renderPreview(); selectItem(sel.id);
    msg('已删除');
  };

  document.getElementById('btnNew').onclick = function () {
    var n = JSON.parse(JSON.stringify(items[0]));
    n.id = 'new-' + Date.now();
    n.name = '新条目';
    n.text = '';
    n.pinned = false;
    n.order = 50;
    items.push(n);
    renderList(); selectItem(n.id);
    document.getElementById('fName').focus();
    msg('新条目已建，改完点「保存到条目库」');
  };

  document.getElementById('btnPreset').onclick = function () {
    msg('预设：可存/读/导入导出（原有能力），新增「按用途自动选」——同名预设自动匹配');
  };

  document.getElementById('btnCheck').onclick = function () {
    var issues = [];
    if (!items.find(function (x) { return x.id === 'negative' && x.on; })) issues.push('负面段关着——出图可能踩到形象禁忌');
    if (!items.find(function (x) { return x.id === 'character' && x.on; })) issues.push('形象正本关着——她可能就不像她了');
    var tok = estimateTokens(compose());
    if (tok > TOKEN_CAP * 0.05) issues.push('提示词占总窗口 ' + (tok / TOKEN_CAP * 100).toFixed(1) + '%，偏大');
    if (!issues.length) msg('体检通过：负面在、正本在、token 占比正常');
    else msg('体检发现 ' + issues.length + ' 条：\n· ' + issues.join('\n· '), true);
  };

  // 预览页工具
  document.getElementById('pvCopy').onclick = function () {
    if (!lastPrompt) { return; }
    var ta = document.createElement('textarea');
    ta.value = lastPrompt;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); msg('已复制 ' + lastPrompt.length + ' 个字符'); }
    catch (e) { msg('复制失败，正文已选中可手动 Ctrl+C', true); }
    document.body.removeChild(ta);
  };
  document.getElementById('pvAll').onclick = function () {
    items.forEach(function (x) { x.on = true; }); renderList(); renderPreview(); msg('已全开');
  };
  document.getElementById('pvNone').onclick = function () {
    items.forEach(function (x) { x.on = x.id === 'negative'; }); renderList(); renderPreview(); msg('已全关，只留负面');
  };

  // 开关：点条目左侧图标区域切换
  function bindToggle() {
    document.getElementById('list').addEventListener('dblclick', function (e) {
      var it = e.target.closest('.item');
      if (!it) return;
      var x = items.find(function (y) { return y.id === it.getAttribute('data-id'); });
      if (!x) return;
      x.on = !x.on;
      renderList(); renderPreview();
      msg(x.on ? '已启用「' + x.name + '」' : '已关掉「' + x.name + '」');
    });
  }

  // 页签
  document.getElementById('tabs').onclick = function (e) {
    var t = e.target;
    if (!t.getAttribute || !t.getAttribute('data-t')) return;
    document.querySelectorAll('.tabs b').forEach(function (x) { x.classList.remove('on'); });
    t.classList.add('on');
    document.querySelectorAll('.pane').forEach(function (x) { x.classList.remove('on'); });
    var p = document.getElementById('p-' + t.getAttribute('data-t'));
    if (p) p.classList.add('on');
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // 双列表：双击切换开关；单击选中
  renderList();
  renderPreview();
  selectItem('style');
  renderWildcards();
  bindToggle();
  document.getElementById('tplCombo').textContent = '理论组合：' + countCombos(document.getElementById('tplIn').value) + ' 种';

  // 暴露给浏览器验证
  window.__proto = { items: items, compose: compose, estimateTokens: estimateTokens, expand: expand, countCombos: countCombos };
})();
