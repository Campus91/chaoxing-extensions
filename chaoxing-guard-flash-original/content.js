/**
 * 学习通挂机守护 Flash - 隔离世界内容脚本
 *
 * Flash 版只做鼠标/挂机检测防护，面板与设置均为精简版。
 * 独立通道：storage 键 cx_flash_settings，消息 source cx-flash-*，
 * 面板/样式前缀 cxf- —— 与主版（chaoxing-guard）可同时安装互不干扰。
 */
(() => {
  'use strict';
  if (window.__CXF_CONTENT__) return;
  window.__CXF_CONTENT__ = true;

  const STORAGE_KEY = 'cx_flash_settings';
  const DEFAULTS = {
    enabled: true,         // 总开关
    mouseSim: true,        // 模拟鼠标活动
    mouseInterval: 4,      // 鼠标活动间隔（秒）
    visibilitySpoof: true, // 可见性伪装
    autoResume: true,      // 自动续播
    autoConfirm: true      // 检测弹窗自动确认
  };

  let S = Object.assign({}, DEFAULTS);
  const isTop = (window === window.top);

  function sendToTop(payload) {
    try {
      let w = window;
      while (w.parent && w.parent !== w) w = w.parent;
      payload.source = 'cx-flash-relay';
      w.postMessage(payload, '*');
    } catch (e) { /* 跨域不可达则忽略 */ }
  }

  function pushSettings() {
    try { window.postMessage({ source: 'cx-flash-settings', settings: S }, '*'); } catch (e) { /* 忽略 */ }
  }

  function loadSettings() {
    try {
      chrome.storage.local.get(STORAGE_KEY, (r) => {
        S = Object.assign({}, DEFAULTS, (r && r[STORAGE_KEY]) || {});
        pushSettings();
        if (isTop) syncPanel();
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes[STORAGE_KEY]) {
          S = Object.assign({}, DEFAULTS, changes[STORAGE_KEY].newValue || {});
          pushSettings();
          if (isTop) syncPanel();
        }
      });
    } catch (e) { pushSettings(); }
  }

  // ---- MAIN 世界状态 → 顶层面板 ----
  const lastSeen = {};
  const total = { mouseMoves: 0, resumed: 0, confirmed: 0 };

  function handleMain(d) {
    if (d.type === 'log') {
      appendLog(String(d.msg || ''));
      return;
    }
    if (d.type === 'stats') {
      const depth = String(d.depth || 0);
      const prev = lastSeen[depth] || { mouseMoves: 0, resumed: 0, confirmed: 0 };
      total.mouseMoves += Math.max(0, (d.mouseMoves || 0) - (prev.mouseMoves || 0));
      total.resumed += Math.max(0, (d.resumed || 0) - (prev.resumed || 0));
      total.confirmed += Math.max(0, (d.confirmed || 0) - (prev.confirmed || 0));
      lastSeen[depth] = { mouseMoves: d.mouseMoves || 0, resumed: d.resumed || 0, confirmed: d.confirmed || 0 };
      renderTotals();
    }
  }

  window.addEventListener('message', (e) => {
    const d = e && e.data;
    if (!d) return;
    if (d.source === 'cx-flash-main') {
      if (isTop) handleMain(d);
      else sendToTop({ main: d });
    } else if (d.source === 'cx-flash-relay' && isTop) {
      if (d.main) handleMain(d.main);
    }
  });

  // ================== 悬浮控制面板（仅顶层） ==================
  let logLines = [];

  function appendLog(msg) {
    if (!msg) return;
    const time = new Date().toTimeString().slice(0, 8);
    logLines.push('[' + time + '] ' + msg);
    if (logLines.length > 6) logLines.shift();
    const box = document.getElementById('cxfLog');
    if (box) box.textContent = logLines.join('\n');
  }

  function renderTotals() {
    const el = document.getElementById('cxfStat');
    if (el) el.textContent = '鼠标活动 ' + total.mouseMoves + ' · 续播 ' + total.resumed + ' · 弹窗 ' + total.confirmed;
  }

  function mountPanel() {
    if (document.getElementById('cxfPanel')) return;

    const panel = document.createElement('div');
    panel.id = 'cxfPanel';
    panel.innerHTML = [
      '<div class="cxf-head" id="cxfHead">',
      '  <span class="cxf-title">🛡️ 挂机守护 Flash</span>',
      '  <span class="cxf-min" id="cxfMin">—</span>',
      '</div>',
      '<div class="cxf-body" id="cxfBody">',
      '  <label class="cxf-row"><input type="checkbox" id="cxfEnabled"> 启用守护</label>',
      '  <label class="cxf-row"><input type="checkbox" id="cxfMouseSim"> 模拟鼠标活动</label>',
      '  <div class="cxf-row cxf-speed"><span>活动间隔</span>',
      '    <select id="cxfInterval">',
      '      <option value="2">2 秒</option>',
      '      <option value="4">4 秒</option>',
      '      <option value="6">6 秒</option>',
      '      <option value="10">10 秒</option>',
      '    </select>',
      '  </div>',
      '  <label class="cxf-row"><input type="checkbox" id="cxfVis"> 可见性伪装</label>',
      '  <label class="cxf-row"><input type="checkbox" id="cxfResume"> 自动续播</label>',
      '  <label class="cxf-row"><input type="checkbox" id="cxfConfirm"> 弹窗自动确认</label>',
      '  <div class="cxf-stat" id="cxfStat">鼠标活动 0 · 续播 0 · 弹窗 0</div>',
      '  <div class="cxf-log" id="cxfLog"></div>',
      '</div>'
    ].join('');
    document.documentElement.appendChild(panel);

    const $ = (id) => panel.querySelector('#' + id);

    $('cxfMin').addEventListener('click', () => {
      const body = $('cxfBody');
      const folded = body.style.display === 'none';
      body.style.display = folded ? 'block' : 'none';
      $('cxfMin').textContent = folded ? '—' : '🛡️';
    });

    $('cxfEnabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
    $('cxfMouseSim').addEventListener('change', (e) => save({ mouseSim: e.target.checked }));
    $('cxfInterval').addEventListener('change', (e) => save({ mouseInterval: Number(e.target.value) }));
    $('cxfVis').addEventListener('change', (e) => save({ visibilitySpoof: e.target.checked }));
    $('cxfResume').addEventListener('change', (e) => save({ autoResume: e.target.checked }));
    $('cxfConfirm').addEventListener('change', (e) => save({ autoConfirm: e.target.checked }));

    const head = $('cxfHead');
    let dragging = false, ox = 0, oy = 0;
    head.addEventListener('mousedown', (e) => {
      if (e.target.id === 'cxfMin') return;
      dragging = true;
      const rect = panel.getBoundingClientRect();
      ox = e.clientX - rect.left;
      oy = e.clientY - rect.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      panel.style.left = Math.max(0, e.clientX - ox) + 'px';
      panel.style.top = Math.max(0, e.clientY - oy) + 'px';
      panel.style.right = 'auto';
    });
    document.addEventListener('mouseup', () => { dragging = false; });

    syncPanel();
  }

  function syncPanel() {
    const $ = (id) => document.getElementById(id);
    if (!$('cxfEnabled')) return;
    $('cxfEnabled').checked = !!S.enabled;
    $('cxfMouseSim').checked = !!S.mouseSim;
    $('cxfInterval').value = String(S.mouseInterval);
    $('cxfVis').checked = !!S.visibilitySpoof;
    $('cxfResume').checked = !!S.autoResume;
    $('cxfConfirm').checked = !!S.autoConfirm;
  }

  function save(patch) {
    S = Object.assign({}, S, patch);
    try {
      const obj = {};
      obj[STORAGE_KEY] = S;
      chrome.storage.local.set(obj);
    } catch (e) { /* 无 storage 权限时仅内存生效 */ }
    pushSettings();
    if (isTop) syncPanel();
  }

  loadSettings();
  if (isTop) mountPanel();
})();
