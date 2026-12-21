/**
 * 学习通挂机守护 - 页面世界补丁（MAIN world / document_start）
 *
 * 与页面脚本同世界运行，抢在页面脚本之前生效：
 *  1. 伪装可见性/焦点 —— 防「离开页面或最小化就暂停/不计时长」
 *  2. 拦截 visibilitychange / blur / mouseleave 等检测监听的注册
 *  3. 周期性模拟鼠标活动 —— 让鼠标闲置检测拿到不断变化的坐标
 *  4. 看门狗 —— 被检测机制暂停的视频自动续播
 *     （绝不代替用户「开始播放」从未播过的视频，也不打断用户手动暂停）
 *  5. 检测类弹窗自动确认（文案白名单，绝不触碰答题/提交相关元素）
 *
 * 设置由同帧的 content.js（隔离世界）通过 postMessage 推送，source='cx-flash-settings'。
 * 状态/日志通过 postMessage（source='cx-flash-main'）回传给 content.js，再汇总到顶层面板。
 */
(() => {
  'use strict';
  if (window.__CXF_PATCH__) return;
  window.__CXF_PATCH__ = true;

  // 与 popup.js / content.js 保持一致的默认值
  const S = {
    enabled: true,        // 总开关
    mouseSim: true,       // 模拟鼠标活动
    mouseInterval: 4,     // 鼠标活动间隔（秒）
    visibilitySpoof: true,// 可见性伪装
    autoResume: true,     // 自动续播
    autoConfirm: true     // 检测弹窗自动确认
  };

  const stat = { mouseMoves: 0, resumed: 0, confirmed: 0, taskDone: 0 };

  // 计算当前帧深度（顶层面板按深度去重统计）
  function frameDepth() {
    let d = 0, w = window;
    try { while (w.parent && w.parent !== w) { d++; w = w.parent; } } catch (e) { /* 跨域到此为止 */ }
    return d;
  }
  const DEPTH = frameDepth();

  // ---------- 与隔离世界通信 ----------
  function emit(payload) {
    try {
      payload.source = 'cx-flash-main';
      payload.depth = DEPTH;
      window.postMessage(payload, '*');
    } catch (e) { /* 忽略 */ }
  }

  const recentLog = new Map();
  function log(msg) {
    const now = Date.now();
    if ((recentLog.get(msg) || 0) + 10000 > now) return; // 同一条 10 秒内只发一次
    recentLog.set(msg, now);
    emit({ type: 'log', msg: msg });
  }

  window.addEventListener('message', (e) => {
    const d = e && e.data;
    if (!d || d.source !== 'cx-flash-settings') return;
    const wasSpoof = S.enabled && S.visibilitySpoof;
    Object.assign(S, d.settings || {});
    applyVisibility(S.enabled && S.visibilitySpoof);
    syncMouseTimer();
    const isSpoof = S.enabled && S.visibilitySpoof;
    if (wasSpoof && !isSpoof) log('守护已关闭，建议刷新页面以完全恢复原始行为');
  });

  // ---------- 1. 可见性 / 焦点伪装 ----------
  let visibilitySpoofed = false;
  function applyVisibility(on) {
    try {
      if (on && !visibilitySpoofed) {
        Object.defineProperty(document, 'hidden', { get: function () { return false; }, configurable: true });
        Object.defineProperty(document, 'webkitHidden', { get: function () { return false; }, configurable: true });
        Object.defineProperty(document, 'visibilityState', { get: function () { return 'visible'; }, configurable: true });
        Object.defineProperty(document, 'webkitVisibilityState', { get: function () { return 'visible'; }, configurable: true });
        document.hasFocus = function () { return true; };
        // 拦截 onblur 属性式注册（window.onblur = fn）
        Object.defineProperty(window, 'onblur', { get: function () { return null; }, set: function () {}, configurable: true });
        visibilitySpoofed = true;
      } else if (!on && visibilitySpoofed) {
        // 删除实例属性即恢复 Document.prototype / WindowEventHandlers.prototype 上的原实现
        delete document.hidden;
        delete document.webkitHidden;
        delete document.visibilityState;
        delete document.webkitVisibilityState;
        delete document.hasFocus;
        delete window.onblur;
        visibilitySpoofed = false;
      }
    } catch (e) { /* 忽略 */ }
  }
  // 默认全开，抢在页面脚本之前生效；若用户存储里是关闭状态，设置同步后会自动还原
  applyVisibility(true);

  // ---------- 2. 检测监听拦截（仅拦截补丁之后注册的监听） ----------
  const BLOCKED = ['visibilitychange', 'webkitvisibilitychange', 'blur', 'pagehide', 'freeze', 'mouseleave', 'mouseout'];
  const origAddEventListener = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    if (S.enabled && S.visibilitySpoof && BLOCKED.indexOf(String(type)) !== -1) {
      log('已拦截检测监听注册: ' + type);
      return;
    }
    return origAddEventListener.call(this, type, fn, opts);
  };

  // ---------- 3. 模拟鼠标活动 ----------
  let mouseTimer = null;
  function dispatchMove(x, y) {
    try {
      const common = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y };
      document.dispatchEvent(new MouseEvent('mousemove', common));
      window.dispatchEvent(new MouseEvent('mousemove', common));
      try {
        document.dispatchEvent(new PointerEvent('pointermove', Object.assign({
          pointerType: 'mouse', isPrimary: true, pointerId: 1
        }, common)));
      } catch (e) { /* 老浏览器无 PointerEvent 则跳过 */ }
      stat.mouseMoves++;
    } catch (e) { /* 忽略 */ }
  }

  function mouseTick() {
    mouseTimer = null;
    const base = Math.max(1, Number(S.mouseInterval) || 4) * 1000;
    const delay = base * (0.7 + Math.random() * 0.6); // ±30% 随机化，避免完美周期
    if (S.enabled && S.mouseSim) {
      const w = Math.max(320, window.innerWidth || 1280);
      const h = Math.max(240, window.innerHeight || 720);
      let x = 60 + Math.floor(Math.random() * (w - 120));
      let y = 60 + Math.floor(Math.random() * (h - 120));
      const steps = 2 + Math.floor(Math.random() * 3); // 一次小的「移动路径」而非单点
      for (let i = 0; i < steps; i++) {
        dispatchMove(x, y);
        x += Math.floor(Math.random() * 36) - 18;
        y += Math.floor(Math.random() * 28) - 14;
      }
    }
    mouseTimer = setTimeout(mouseTick, delay);
  }
  function syncMouseTimer() {
    if (mouseTimer == null) mouseTimer = setTimeout(mouseTick, 500);
  }
  syncMouseTimer();

  // ---------- 4. 看门狗：自动续播 ----------
  // 记录真实用户输入时间（isTrusted），用于区分「用户手动暂停」与「检测机制暂停」
  let lastUserInput = 0;
  ['pointerdown', 'mousedown', 'keydown'].forEach(function (t) {
    window.addEventListener(t, function (e) { if (e.isTrusted) lastUserInput = Date.now(); }, true);
  });

  function trackVideo(v) {
    if (v.__cxgTracked) return;
    v.__cxgTracked = true;
    v.addEventListener('playing', function () {
      v.__cxgStarted = true;      // 只有播起来过的视频才参与自动续播
      v.__cxgUserPaused = false;
    }, true);
    v.addEventListener('pause', function () {
      // 距最近一次真实用户操作 < 800ms → 视为用户主动暂停
      v.__cxgUserPaused = (Date.now() - lastUserInput) < 800;
      if (v.__cxgUserPaused) log('用户手动暂停，不自动续播');
    }, true);
    // 播放自然结束（供「播完才切下一节」模式使用）
    v.addEventListener('ended', function () {
      emit({ type: 'videoended' });
    }, true);
  }

  setInterval(function () {
    const vids = document.querySelectorAll('video');
    for (let i = 0; i < vids.length; i++) trackVideo(vids[i]);
    if (!S.enabled || !S.autoResume) return;
    for (let i = 0; i < vids.length; i++) {
      const v = vids[i];
      if (v.paused && !v.ended && v.__cxgStarted && !v.__cxgUserPaused) {
        try {
          const p = v.play();
          if (p && p.catch) p.catch(function () { /* 忽略 */ });
          stat.resumed++;
          log('视频被外部暂停（疑似检测机制），已自动续播');
        } catch (e) { /* 忽略 */ }
      }
    }
  }, 3000);

  // ---------- 5. 检测弹窗自动确认 ----------
  const BTN_TEXT = /^(继续播放|继续学习|继续观看|继续|确定|确认|知道了|我知道|我知道了|仍在学习|我在学习|是的|是的，我在|关闭提示|好的)$/;
  const DIALOG_KEYWORDS = /(鼠标|挂机|离开|最小化|长时间未操作|无人操作|仍在学习|继续学习|检测|验证|防作弊|暂停|确认学习)/;
  const DANGEROUS = /(提交|答案|选项|试题|作业|考试|删除|退出|登录|支付)/;

  function tryConfirmDialog() {
    if (!S.enabled || !S.autoConfirm) return;
    const nodes = document.querySelectorAll('a, button, [role=button], .btn, input[type=button], input[type=submit]');
    for (let i = 0; i < nodes.length; i++) {
      const b = nodes[i];
      if (!(b.offsetWidth || b.offsetHeight || b.getClientRects().length)) continue;
      const txt = String(b.value || b.textContent || '').trim();
      if (!txt || txt.length > 12 || !BTN_TEXT.test(txt)) continue;
      // 向上最多 4 层收集弹窗文案做二次确认，避免误点普通确认框
      let scope = b;
      for (let k = 0; k < 4 && scope.parentElement; k++) scope = scope.parentElement;
      const popText = String(scope.textContent || '').slice(0, 400);
      if (!popText || DANGEROUS.test(popText)) continue;
      if (!DIALOG_KEYWORDS.test(popText)) continue;
      try {
        b.click();
        stat.confirmed++;
        log('已自动确认检测弹窗：「' + txt + '」');
      } catch (e) { /* 忽略 */ }
      break; // 每轮只处理一个
    }
  }

  let confirmTimer = null;
  function scheduleConfirm() {
    if (confirmTimer != null) return;
    confirmTimer = setTimeout(function () { confirmTimer = null; tryConfirmDialog(); }, 600);
  }
  try {
    new MutationObserver(scheduleConfirm).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) { /* 忽略 */ }
  setInterval(scheduleConfirm, 2500); // 兜底轮询

  // ---------- 状态回传（数值变化时 + 每 15 秒） ----------
  let lastSent = { mouseMoves: -1, resumed: -1, confirmed: -1, taskDone: -1 };
  function pushStats() {
    if (stat.mouseMoves === lastSent.mouseMoves && stat.resumed === lastSent.resumed && stat.confirmed === lastSent.confirmed && stat.taskDone === lastSent.taskDone) return;
    lastSent = { mouseMoves: stat.mouseMoves, resumed: stat.resumed, confirmed: stat.confirmed, taskDone: stat.taskDone };
    emit({ type: 'stats', mouseMoves: stat.mouseMoves, resumed: stat.resumed, confirmed: stat.confirmed, taskDone: stat.taskDone });
  }
  setInterval(pushStats, 15000);
  setTimeout(pushStats, 4000);
})();
