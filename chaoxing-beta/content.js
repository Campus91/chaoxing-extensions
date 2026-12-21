(() => {
  'use strict';
  if (globalThis.SuiteCourse || !globalThis.SuiteSettings || !globalThis.SuiteCourseFeatures) return;
  const F = globalThis.SuiteCourseFeatures;
  const classifier = SuiteSettings.classifyCourseURL;
  const kind = F.scope(window, classifier);
  if (!kind) return;

  const topFrame = window === top;
  const birth = performance.timeOrigin;
  const frameInstance = F.requestId();
  let settings = null;
  let context = null;
  let chapter = null;
  let route = F.frameKey(document);
  let chapterRoute = '';
  let settingsError = '';
  let settingsFresh = false;
  const retiredFrames = new Set();
  let running = null;
  let localSeq = 0;
  let quizState = null;
  let pendingScan = false;
  let mouseTimer;
  let countdown;
  let deadline = 0;
  let dumpTimer;
  let dumpRows = null;
  let opened = false;
  let mouseMoves = 0;
  let resumed = 0;
  let confirmed = 0;
  let lastSnapshot = '';
  let panel = null;
  let reportedTaskCount = 0;
  const logs = [];
  const tracked = new Map();
  const videoHistory = new WeakMap();
  const listeners = new Set();
  const quizMessages = new Set();
  const frameKey = () => F.frameKey(document);
  const send = message => Promise.resolve().then(() => chrome.runtime.sendMessage(message)).catch(() => null);
  const canRun = () => settingsFresh && !!settings?.enabled && kind === F.scope(window, classifier);
  const isActive = () => canRun() && !!(topFrame ? chapter : context) && frameKey() === route &&
    (!topFrame || chapter.phase !== 'navigating');
  const activeToken = () => topFrame ? chapter?.token : context;

  function relay(event) {
    if (topFrame) {
      onReport(event, 0, 'top');
      return Promise.resolve({ ok: true });
    }
    return send({ type: 'suite:event', event });
  }

  function broadcast(event) {
    return send({ type: 'suite:broadcast', event });
  }

  globalThis.SuiteCourse = Object.freeze({
    kind, topFrame, canRun, isActive, send, relay, token: activeToken, route: frameKey,
    settings: () => settings,
    subscribe(callback) {
      listeners.add(callback);
      callback();
    },
    subscribeMessage(callback) { quizMessages.add(callback); },
    updateQuiz(state) {
      quizState = state;
      if (state?.reason) log(state.reason);
      scheduleScan();
    }
  });

  function log(message) {
    if (!isActive()) return;
    relay({ kind: 'log', token: activeToken(), message });
  }

  function appendLog(message) {
    if (logs[logs.length - 1]?.message === message) return;
    logs.push({ time: Date.now(), message });
    if (logs.length > 120) logs.shift();
    render();
  }

  function reportNotify(title, message, badge) {
    send({ type: 'notify', title, message, badge }).then(result => {
      if (result?.ok === false && canRun()) appendLog('系统通知不可用');
    });
  }

  function notifySubscribers() {
    for (const listener of listeners) listener();
  }

  function hello(retry = false) {
    if (topFrame || !canRun() || context) return;
    relay({ kind: 'hello' }).then(result => {
      if (!result?.ok && !retry && running) {
        const signal = running.signal;
        const timer = setTimeout(() => { if (!signal.aborted) hello(true); }, 350);
        signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
      }
    });
  }

  function stopCountdown() {
    clearTimeout(countdown);
    countdown = undefined;
    deadline = 0;
  }

  function markNavigation() {
    if (!chapter) return;
    stopCountdown();
    chapter.cancelled = true;
    chapter.phase = 'navigating';
    syncGuard();
    publishContext();
    notifySubscribers();
    render();
  }

  function startChapter() {
    stopCountdown();
    chapterRoute = F.chapterKey(document);
    if (chapter) {
      for (const [id, frame] of chapter.frames) if (id !== 0) retiredFrames.add(frame.frameInstance);
    }
    chapter = F.createChapterState(F.requestId());
    reportedTaskCount = 0;
    opened = false;
    quizState = null;
    lastSnapshot = '';
    route = frameKey();
    publishContext();
    notifySubscribers();
  }

  function publishContext() {
    const token = chapter?.phase === 'navigating' ? '' : chapter?.token || '';
    broadcast({ kind: 'context', token, retired: [...retiredFrames].slice(-128) });
  }

  function resetFrame(token) {
    if (context === token) return;
    context = token || null;
    quizState = null;
    opened = false;
    route = frameKey();
    for (const [video, state] of tracked) releaseVideo(video, state);
    tracked.clear();
    lastSnapshot = '';
    syncGuard();
    notifySubscribers();
    scheduleScan();
  }

  function onReport(event, frameId, documentId) {
    if (!topFrame || !canRun() || !chapter || !event || typeof event.kind !== 'string') return;
    if (event.kind === 'hello') {
      publishContext();
      return;
    }
    if (event.token !== chapter.token) return;
    if (event.kind === 'frame') {
      if (!chapter.add(frameId, documentId, event)) return;
      evaluate();
    } else if (event.kind === 'log') {
      appendLog(event.message);
    } else if (event.kind === 'quiz-claim') {
      const source = chapter.frames.get(frameId);
      const key = event.scope === 'chapter' ? 'chapter' : event.scope + '|' + frameId + '|' + event.identity;
      const allow = settings.modQuiz && !chapter.switched && chapter.phase !== 'navigating' &&
        source?.documentId === documentId && chapter.claim(key);
      const response = { kind: 'quiz-grant', token: event.token, request: event.request, allow };
      if (frameId === 0) {
        for (const listener of quizMessages) listener(response);
      } else {
        broadcast(response);
      }
    } else if (event.kind === 'diagnostic' && dumpRows && event.request === dumpRows.request) {
      dumpRows.frames.set(frameId, event.summary);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || sender.tab || !message?.event) return;
    const event = message.event;
    if (topFrame && message.type === 'suite:event') onReport(event, message.frameId, message.documentId);
    if (message.type !== 'suite:broadcast' || !canRun()) return;
    if (event.kind === 'context' && !topFrame) {
      resetFrame(event.retired?.includes(frameInstance) ? '' : event.token);
      return;
    }
    if (event.token !== activeToken()) return;
    if (event.kind === 'open-quiz' && !topFrame && event.targetFrame === frameInstance) openQuiz();
    for (const listener of quizMessages) listener(event);
  });

  function framesInDocument() {
    if (kind === 'quiz') return 0;
    return [...document.querySelectorAll('iframe[src]')].filter(frame => {
      if (!F.visible(frame)) return false;
      try {
        const url = new URL(frame.getAttribute('src'), document.baseURI);
        return classifier(url.href) !== '' || !!frame.closest('.ans-attach-ct, [data-task-status]');
      } catch {
        return false;
      }
    }).length;
  }

  function openQuiz() {
    if (opened || !isActive() || !settings.modQuiz || !settings.quizFill || document.hidden) return false;
    const tab = F.quizTab(document);
    if (!tab || tab.matches('[aria-selected="true"], .active') || tab.closest('li.active')) return false;
    opened = true;
    tab.click();
    return true;
  }

  function captureFrame() {
    const payload = {
      kind: 'frame', token: activeToken(), birth, frameInstance,
      children: framesInDocument(), tasks: F.taskEvidence(document),
      quiz: F.quizInventory(document, kind), quizState, hasTab: !!F.quizTab(document),
      media: [...tracked].filter(([video]) => F.visible(video)).map(([video]) => ({
        progress: Number.isFinite(video.duration) && video.duration > 0 ?
          Math.round(Math.min(video.currentTime / video.duration, 1) * 100) : 0,
        ended: video.ended
      })),
      mouseMoves, resumed, confirmed
    };
    const json = JSON.stringify(payload);
    if (json === lastSnapshot) return;
    lastSnapshot = json;
    relay({ ...payload, seq: ++localSeq });
  }

  function evaluate() {
    if (!chapter) return;
    const result = F.assessment(chapter.frames, settings.autoNextMode);
    const current = chapter;
    if (settings.modBasic && result.complete > reportedTaskCount) {
      reportedTaskCount = result.complete;
      const message = '学习通已确认 ' + result.complete + ' 个任务点完成';
      appendLog(message);
      reportNotify('任务点完成', message, '学');
    }
    if (settings.modQuiz && settings.quizFill && result.canOpenQuiz && result.hasQuiz && !opened &&
        ![...chapter.frames.values()].some(frame => frame.quizState?.scope === 'chapter')) {
      const tabs = [...chapter.frames].filter(([, frame]) => frame.hasTab);
      if (tabs.length === 1) {
        const [[frameId, frame]] = tabs;
        if (frameId === 0) openQuiz();
        else {
          opened = true;
          broadcast({ kind: 'open-quiz', token: chapter.token, targetFrame: frame.frameInstance });
        }
      }
    }
    const maySwitch = canRun() && settings.modBasic && settings.autoNextMode !== 'off' &&
      !current.cancelled && !current.switched && !document.hidden && result.canSwitch;
    if (!maySwitch) {
      stopCountdown();
      if (current.phase !== 'navigating') current.phase = result.pendingQuiz || (result.hasQuiz && !result.quizDone)
        ? 'quiz' : (result.allEnded ? 'ended' : 'playing');
      render();
      return;
    }
    if (deadline) {
      render();
      return;
    }
    current.phase = 'countdown';
    deadline = Date.now() + settings.nextDelay * 1000;
    countdown = setTimeout(() => {
      stopCountdown();
      if (!isActive() || !settings.modBasic || document.hidden || chapter !== current || current.cancelled ||
          F.chapterKey(document) !== chapterRoute || !F.assessment(current.frames, settings.autoNextMode).canSwitch) {
        render();
        return;
      }
      const next = F.findNext(document);
      current.switched = true;
      if (!next) {
        current.phase = 'ended';
        appendLog('没有可用的下一节按钮，请在章节列表中查看');
        return;
      }
      current.phase = 'navigating';
      if ([...document.querySelectorAll(F.PROMPTS)].some(F.visible)) {
        current.phase = 'quiz';
        appendLog('页面有待处理对话框，请处理后手动切换章节');
        return;
      }
      syncGuard();
      publishContext();
      notifySubscribers();
      next.click();
      appendLog('已请求切换下一节');
    }, settings.nextDelay * 1000);
    render();
  }

  function releaseVideo(video, state) {
    state.events.abort();
    restoreProperty(video, state, 'playbackRate');
    restoreProperty(video, state, 'muted');
    clearTimeout(state.promptTimer);
  }

  function restoreProperty(video, state, key) {
    const owned = state.owned[key];
    if (owned && video[key] === owned.value) video[key] = owned.previous;
    delete state.owned[key];
  }

  function setProperty(video, state, key, value) {
    const owned = state.owned[key];
    if (owned && video[key] !== owned.value) {
      delete state.owned[key];
      state.overrides.add(key);
    }
    if (state.overrides.has(key) || video[key] === value) return;
    const previous = owned?.previous ?? video[key];
    try {
      video[key] = value;
      state.owned[key] = { value: video[key], previous };
    } catch {
      state.overrides.add(key);
    }
  }

  function sourceOf(video) {
    return video.srcObject || (video.hasAttribute('src') ? video.src : video.currentSrc) ||
      video.querySelector('source[src]')?.src || '';
  }

  function startMedia(video, state, resume = false) {
    if (!isActive() || !video.paused || video.ended || video.error || document.hidden ||
        !state.source || state.source !== sourceOf(video)) return;
    const history = state.history;
    if (!resume) {
      if (history.started || history.paused || history.attempted) return;
      history.attempted = true;
    }
    try {
      Promise.resolve(video.play()).catch(() => {
        if (!state.events.signal.aborted) log('浏览器阻止了播放，请点击播放器开始');
      });
    } catch {
      log('浏览器阻止了播放，请点击播放器开始');
    }
  }

  function connectVideo(video, source) {
    const previous = videoHistory.get(video);
    const history = previous?.source === source ? previous :
      { source, started: !video.paused, paused: false, attempted: false };
    videoHistory.set(video, history);
    const state = { source, history, owned: {}, overrides: new Set(), events: new AbortController(), userAt: -Infinity };
    const options = { signal: state.events.signal };
    const start = () => {
      history.started = true;
      history.paused = false;
      clearTimeout(state.promptTimer);
      scheduleScan();
    };
    const pause = () => {
      if (!history.started || video.ended || source !== sourceOf(video)) return;
      history.paused = true;
      if (!isActive() || !settings.modGuard || !settings.autoResume || kind !== 'player' ||
          performance.now() - state.userAt < 1500 || video.seeking) {
        scheduleScan();
        return;
      }
      // A pause alone is ambiguous. Resume only when the player presents its known playback prompt.
      state.promptTimer = setTimeout(() => {
        if (!settings?.modGuard || !settings.autoResume || !settings.autoConfirm || !state.history.paused ||
            !isActive() || state.events.signal.aborted || !video.paused || source !== sourceOf(video) ||
            document.hidden || performance.now() - state.userAt < 1500 ||
            [...tracked].filter(([item]) => F.visible(item)).length !== 1) return;
        const button = F.playbackDialog(document);
        if (!button) return;
        confirmed++;
        button.click();
        queueMicrotask(() => {
          if (state.events.signal.aborted || !isActive() || !settings.modGuard || !settings.autoResume) return;
          if (video.paused && !F.playbackDialog(document)) {
            resumed++;
            startMedia(video, state, true);
          }
          log('已处理播放器的继续播放提示');
          scheduleScan();
        });
      }, 250);
      scheduleScan();
    };
    video.addEventListener('playing', start, options);
    video.addEventListener('pause', pause, options);
    for (const event of ['durationchange', 'timeupdate', 'ended', 'emptied', 'loadstart', 'loadedmetadata', 'error']) {
      video.addEventListener(event, scheduleScan, options);
    }
    return state;
  }

  function syncVideos() {
    const enabled = isActive() && (settings.modBasic || settings.modGuard);
    const present = enabled ? new Set(document.querySelectorAll('video')) : new Set();
    for (const [video, state] of tracked) {
      if (present.has(video) && state.source === sourceOf(video)) continue;
      releaseVideo(video, state);
      tracked.delete(video);
    }
    for (const video of present) {
      if (!tracked.has(video)) tracked.set(video, connectVideo(video, sourceOf(video)));
      const state = tracked.get(video);
      if (settings.modBasic) {
        if (state.speed !== settings.speed) state.overrides.delete('playbackRate');
        if (state.quiet !== settings.muted) state.overrides.delete('muted');
        state.speed = settings.speed;
        state.quiet = settings.muted;
        setProperty(video, state, 'playbackRate', settings.speed);
        if (settings.muted) setProperty(video, state, 'muted', true);
        else restoreProperty(video, state, 'muted');
        if (settings.autoPlay && F.visible(video) && ![...document.querySelectorAll(F.PROMPTS)].some(F.visible)) startMedia(video, state);
      } else {
        restoreProperty(video, state, 'playbackRate');
        restoreProperty(video, state, 'muted');
        delete state.speed;
        delete state.quiet;
      }
    }
  }

  function mouseTick() {
    mouseTimer = undefined;
    if (!isActive() || kind !== 'player' || !settings.modGuard || !settings.mouseSim) return;
    const video = [...tracked.keys()].find(item => !item.paused && !item.ended);
    if (video && !document.hidden && ![...document.querySelectorAll(F.PROMPTS)].some(F.visible)) {
      const rect = video.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true, view: window }));
      mouseMoves++;
      scheduleScan();
    }
    mouseTimer = setTimeout(mouseTick, settings.mouseInterval * 1000);
  }

  function syncGuard() {
    clearTimeout(mouseTimer);
    mouseTimer = undefined;
    if (kind !== 'player' && kind !== 'course' && kind !== 'cards') return;
    const guardOn = isActive() && settings.modGuard;
    window.postMessage({ source: 'suite-local-playback', visible: !!(guardOn && settings.visibilitySpoof) }, location.origin);
    if (guardOn && kind === 'player' && settings.mouseSim) mouseTimer = setTimeout(mouseTick, settings.mouseInterval * 1000);
  }

  function copyText(text) {
    return Promise.resolve().then(() => navigator.clipboard.writeText(text));
  }

  function requestDiagnostic() {
    if (!isActive() || !chapter) return;
    clearTimeout(dumpTimer);
    const request = F.requestId();
    dumpRows = { request, frames: new Map() };
    const event = { kind: 'diagnostic-request', request, token: chapter.token };
    for (const listener of quizMessages) listener(event);
    broadcast(event);
    render();
    dumpTimer = setTimeout(() => {
      if (dumpRows?.request !== request) return;
      const report = JSON.stringify([...dumpRows.frames.values()], null, 2);
      dumpRows = null;
      panel?.setDiagnostic(report);
      render();
    }, 500);
  }

  function render() {
    if (!topFrame) return;
    if (!settings?.enabled || !settings.modPanel || kind !== F.scope(window, classifier)) {
      panel?.destroy();
      panel = null;
      return;
    }
    if (!panel) {
      if (!document.body || !globalThis.SuiteCoursePanel) return;
      panel = SuiteCoursePanel.create({
        save: patch => store.save(patch),
        cancel() {
          if (chapter) chapter.cancelled = true;
          stopCountdown();
          appendLog('本章自动切换已取消');
          evaluate();
        },
        diagnostic: requestDiagnostic,
        copy: copyText
      });
    }
    panel.update({ settings, chapter, deadline, logs, settingsError, dumpBusy: !!dumpRows });
  }

  function scan() {
    pendingScan = false;
    if (!canRun()) {
      if (running) stop();
      return;
    }
    const nextRoute = frameKey();
    if (topFrame && F.chapterKey(document) !== chapterRoute) startChapter();
    else if (nextRoute !== route) {
      resetFrame('');
      route = nextRoute;
      hello();
    }
    if (isActive()) {
      syncVideos();
      captureFrame();
    }
    render();
  }

  function scheduleScan() {
    if (!running || pendingScan) return;
    pendingScan = true;
    queueMicrotask(scan);
  }

  function stop() {
    if (isActive() && !topFrame) relay({ kind: 'frame', token: activeToken(), birth, seq: ++localSeq, gone: true });
    running?.abort();
    running = null;
    chapter = null;
    context = null;
    stopCountdown();
    clearTimeout(dumpTimer);
    dumpRows = null;
    lastSnapshot = '';
    for (const [video, state] of tracked) releaseVideo(video, state);
    tracked.clear();
    quizState = null;
    syncGuard();
    render();
  }

  function start() {
    if (running) return;
    running = new AbortController();
    const signal = running.signal;
    const observer = new MutationObserver(records => {
      if (records.some(record => !record.target.closest?.('#cxgPanel'))) scheduleScan();
    });
    observer.observe(document, { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['class', 'hidden', 'aria-current', 'aria-hidden', 'src', 'title', 'data-task-status'] });
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    for (const type of ['popstate', 'hashchange']) {
      window.addEventListener(type, scheduleScan, { signal });
    }
    window.addEventListener('pagehide', stop, { signal, once: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopCountdown();
      if (topFrame) evaluate();
      scheduleScan();
      notifySubscribers();
    }, { signal });
    const trackInput = event => {
      if (!event.isTrusted || event.target.closest?.('#cxgPanel')) return;
      for (const state of tracked.values()) state.userAt = performance.now();
      if (topFrame && event.type === 'click' && event.target.closest?.('a, button, [role="button"], [onclick]')?.closest(
        '#coursetree, .chapter-tree, [data-chapter-id], #nextBtn, .next-btn, .nextChapter, .position-nav')) markNavigation();
    };
    for (const type of ['pointerdown', 'keydown', 'click']) window.addEventListener(type, trackInput, { signal, capture: true });
    if (topFrame) startChapter();
    else hello();
  }

  window.addEventListener('pageshow', () => {
    if (!canRun()) return;
    start();
    syncGuard();
    scheduleScan();
  });

  const store = SuiteSettings.watch((snapshot, error) => {
    const previous = settings;
    settingsFresh = !!snapshot;
    if (snapshot) settings = snapshot;
    else if (!error) settings = null;
    settingsError = error || '';
    if (!canRun()) {
      stop();
    } else {
      start();
      syncGuard();
      if (previous && previous.modBasic && !settings.modBasic) stopCountdown();
      if (previous && (previous.nextDelay !== settings.nextDelay || previous.autoNextMode !== settings.autoNextMode)) stopCountdown();
      scheduleScan();
      if (topFrame) evaluate();
    }
    notifySubscribers();
    render();
  });
})();