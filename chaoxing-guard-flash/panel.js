(() => {
  'use strict';
  const { DEFAULTS } = FlashSettings;
  const LABELS = {
    enabled: '启用守护', mouseSim: '模拟鼠标活动', mouseInterval: '活动间隔',
    visibilitySpoof: '可见性与焦点', autoResume: '自动续播', autoConfirm: '播放提示确认'
  };
  const LOGS = { resumed: '播放已恢复', confirmed: '播放提示已关闭', failed: '未能续播，请手动继续' };

  function controls(root, change) {
    const fields = new Map();
    const pending = new Map();
    const signal = new AbortController();
    let state;
    let overrides = new Set();

    function render(settings, localOff = new Set()) {
      state = settings;
      overrides = localOff;
      for (const [key, el] of fields) {
        el.disabled = !state || pending.has(key) || (key === 'mouseInterval' && (!state.mouseSim || localOff.has('mouseSim')));
        const value = pending.get(key) ?? state?.[key];
        if (key === 'mouseInterval') el.value = value ?? DEFAULTS.mouseInterval;
        else el.checked = !!value && !localOff.has(key);
      }
    }

    for (const [key, label] of Object.entries(LABELS)) {
      const row = document.createElement('label');
      row.className = 'cxf-row';
      const text = document.createElement('span');
      text.textContent = label;
      const el = document.createElement(key === 'mouseInterval' ? 'select' : 'input');
      el.name = key;
      if (key === 'mouseInterval') {
        for (const seconds of FlashSettings.INTERVALS) {
          const option = document.createElement('option');
          option.value = seconds;
          option.textContent = seconds + ' 秒';
          el.append(option);
        }
      } else el.type = 'checkbox';
      row.append(text, el);
      root.append(row);
      fields.set(key, el);
      el.addEventListener('change', async event => {
        if (!event.isTrusted || el.disabled) return;
        const value = key === 'mouseInterval' ? Number(el.value) : el.checked;
        pending.set(key, value);
        render(state, overrides);
        try {
          await change(key, value);
        } finally {
          pending.delete(key);
          render(state, overrides);
        }
      }, { signal: signal.signal });
    }
    render(null);
    return { render, close: () => signal.abort() };
  }

  function mount(parent, save) {
    const panel = document.createElement('aside');
    panel.id = 'cxfPanel';
    panel.setAttribute('aria-label', '挂机守护 Flash');
    panel.innerHTML = [
      '<div class="cxf-head"><strong>挂机守护 Flash</strong>',
      '<button type="button" aria-expanded="true" aria-label="收起面板">−</button></div>',
      '<div class="cxf-body"><div class="cxf-settings"></div>',
      '<div class="cxf-status" role="status"></div><div class="cxf-stat"></div>',
      '<div class="cxf-log"></div></div>'
    ].join('');
    parent.append(panel);
    const head = panel.querySelector('.cxf-head');
    const button = head.querySelector('button');
    const body = panel.querySelector('.cxf-body');
    const status = panel.querySelector('.cxf-status');
    const stat = panel.querySelector('.cxf-stat');
    const log = panel.querySelector('.cxf-log');
    const view = controls(panel.querySelector('.cxf-settings'), save);
    const lifetime = new AbortController();
    const listen = { signal: lifetime.signal };
    const lines = [];
    let drag;
    let moved = false;

    function place(x, y) {
      moved = true;
      const maxX = Math.max(0, document.documentElement.clientWidth - head.offsetWidth);
      const maxY = Math.max(0, document.documentElement.clientHeight - head.offsetHeight);
      panel.style.left = Math.min(Math.max(0, x), maxX) + 'px';
      panel.style.top = Math.min(Math.max(0, y), maxY) + 'px';
      panel.style.right = 'auto';
    }

    button.addEventListener('click', event => {
      if (!event.isTrusted) return;
      body.hidden = !body.hidden;
      button.setAttribute('aria-expanded', String(!body.hidden));
      button.setAttribute('aria-label', body.hidden ? '展开面板' : '收起面板');
      button.textContent = body.hidden ? '+' : '−';
    }, listen);
    head.addEventListener('pointerdown', event => {
      if (!event.isTrusted || !event.isPrimary || event.button !== 0 || button.contains(event.target)) return;
      const rect = panel.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
      head.setPointerCapture(event.pointerId);
      event.preventDefault();
    }, listen);
    head.addEventListener('pointermove', event => {
      if (event.isTrusted && drag?.id === event.pointerId) place(event.clientX - drag.x, event.clientY - drag.y);
    }, listen);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      head.addEventListener(type, event => { if (drag?.id === event.pointerId) drag = null; }, listen);
    }
    window.addEventListener('resize', () => {
      if (!moved) return;
      const rect = panel.getBoundingClientRect();
      place(rect.left, rect.top);
    }, listen);

    return {
      render(settings, localOff, error, totals, activity, enabled) {
        view.render(settings, localOff);
        status.textContent = error || (!settings ? '等待设置' : !enabled ? '守护已关闭'
          : activity || '等待课程中的视频');
        stat.textContent = '活动 ' + totals.mouseMoves + ' · 续播 ' + totals.resumed + ' · 关闭提示 ' + totals.confirmed;
      },
      note(event, notice) {
        const message = LOGS[event] || LOGS[notice];
        if (!message) return;
        lines.push(message);
        if (lines.length > 6) lines.shift();
        log.textContent = lines.join('\n');
      },
      destroy() {
        lifetime.abort();
        view.close();
        panel.remove();
      }
    };
  }

  globalThis.FlashPanel = Object.freeze({ mount, controls });
})();
