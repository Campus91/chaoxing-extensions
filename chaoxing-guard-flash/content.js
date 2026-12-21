(() => {
  'use strict';
  if (globalThis.__CXF_CONTENT__) return;
  globalThis.__CXF_CONTENT__ = true;

  const { pageKind, zeroCounts, createStats, isSetting, watch } = FlashSettings;
  const top = window === window.top;
  const collection = top ? createStats() : null;
  let session = top ? crypto.randomUUID() : '';
  let admission = 0;
  let settings;
  let panel;
  const localOff = new Set();
  let error = '';
  let suspended = false;
  let currentKind = pageKind(location.href);
  let lastRoute = location.href;
  let scope;
  let activeVideo;
  let mouse;
  let mouseInterval;
  let playback;
  let playbackFlags = '';
  let visibility = false;
  let reportTimer;
  let seq = 0;
  let eventName = '';
  let noticeName = '';
  const counts = zeroCounts();
  const attempted = new WeakMap();

  function render() {
    panel?.render(settings, localOff, error,
      collection?.totals(), scope ? (activeVideo ? '播放页守护已启用' : '等待当前页播放器') : '',
      !!settings?.enabled && !!currentKind && !suspended && !localOff.has('enabled'));
  }

  const store = watch((snapshot, message) => {
    settings = snapshot;
    if (message || error === '读取设置失败') error = message;
    for (const key of localOff) if (snapshot?.[key] === false) localOff.delete(key);
    reconcile();
    if (!top && !session && snapshot?.enabled) void admit();
  });

  async function save(key, value) {
    error = '';
    if (typeof value === 'boolean' && !value) localOff.add(key);
    reconcile();
    try {
      await store.save(key, value);
      localOff.delete(key);
    } catch (reason) {
      error = localOff.has(key) ? '保存失败，当前页面已暂时关闭' : reason.message;
    }
    reconcile();
  }

  function mount() {
    if (!top || panel || suspended || !currentKind || !document.body) return;
    panel = FlashPanel.mount(document.body, save);
  }

  function setVisibility(on) {
    if (visibility === on) return;
    visibility = on;
    window.postMessage({ type: 'cx-flash:visibility', enabled: on }, location.origin);
  }

  function stopFeatures() {
    mouse?.abort();
    mouse = null;
    playback?.abort();
    playback = null;
    activeVideo = null;
    setVisibility(false);
    clearTimeout(reportTimer);
    reportTimer = undefined;
  }

  function mayRun() {
    return !suspended && settings?.enabled && !localOff.has('enabled') &&
      (top || !!session) && pageKind(location.href) === 'player';
  }

  function scan() {
    if (!scope || !mayRun()) return;
    const videos = document.querySelectorAll('video');
    const video = videos.length === 1 ? videos[0] : null;
    if (video !== activeVideo) {
      stopFeatures();
      activeVideo = video;
    }
    if (!video) return render();

    const on = key => settings[key] && !localOff.has(key);
    const isCurrent = () => mayRun() && activeVideo === video && video.isConnected;
    setVisibility(on('visibilitySpoof'));
    if (mouse && (!on('mouseSim') || mouseInterval !== settings.mouseInterval)) {
      mouse.abort();
      mouse = null;
    }
    if (!mouse && on('mouseSim')) {
      mouse = new AbortController();
      mouseInterval = settings.mouseInterval;
      FlashFeatures.createMouseActivity(mouseInterval, mouse.signal, report, isCurrent);
    }
    const flags = [on('autoResume'), on('autoConfirm')];
    if (playback && (String(flags) !== playbackFlags)) {
      playback.abort();
      playback = null;
    }
    if (!playback && flags.some(Boolean)) {
      playback = new AbortController();
      playbackFlags = String(flags);
      if (!attempted.has(video)) attempted.set(video, new WeakMap());
      FlashFeatures.createPlayback(video, { autoResume: flags[0], autoConfirm: flags[1] },
        playback.signal, report, isCurrent, attempted.get(video));
    }
    render();
  }

  function watchForVideo() {
    const controller = new AbortController();
    const hasVideo = node => node.nodeType === Node.ELEMENT_NODE &&
      (node.localName === 'video' || node.querySelector('video'));
    const observer = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(hasVideo))) scan();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    controller.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    return controller;
  }

  function reconcile() {
    mount();
    const featuresEnabled = ['mouseSim', 'visibilitySpoof', 'autoResume', 'autoConfirm']
      .some(key => settings?.[key] && !localOff.has(key));
    if (mayRun() && featuresEnabled && document.body) {
      scope ||= watchForVideo();
      scan();
    } else if (scope) {
      scope.abort();
      scope = null;
      stopFeatures();
    }
    render();
  }

  async function admit() {
    if (top || currentKind !== 'player' || suspended || !settings?.enabled) return;
    const request = ++admission;
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'flash:hello' });
      if (request !== admission || suspended) return;
      session = typeof reply?.session === 'string' ? reply.session : '';
      reconcile();
    } catch {
      if (request === admission) {
        session = '';
        reconcile();
      }
    }
  }

  function report(key, notice = '') {
    if (key) counts[key]++;
    eventName = key;
    noticeName = notice;
    if (reportTimer !== undefined) return;
    reportTimer = setTimeout(() => {
      reportTimer = undefined;
      const snapshot = {
        type: 'flash:report', session, birth: performance.timeOrigin, seq: ++seq, counts: { ...counts },
        event: eventName, notice: noticeName
      };
      if (top) {
        accept({ ...snapshot, frameId: 0, documentId: 'top' });
      } else if (session) {
        void chrome.runtime.sendMessage(snapshot).catch(() => {});
      }
    }, 120);
  }

  function accept(message) {
    if (message.session !== session || suspended || !currentKind ||
        !collection.add(message)) return;
    panel?.note(message.event, message.notice);
    render();
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('worker.js')) return;
    if (message?.type === 'flash:local-setting' && typeof message.value === 'boolean' &&
        isSetting(message.key, message.value)) {
      if (message.value || settings?.[message.key] === false) localOff.delete(message.key);
      else localOff.add(message.key);
      reconcile();
    }
    if (top && !suspended && pageKind(location.href)) {
      if (message?.type === 'flash:session') reply({ session });
      if (message?.type === 'flash:collect') accept(message);
    }
    if (!top && message?.type === 'flash:parent-changed') {
      admission++;
      session = '';
      reconcile();
      void admit();
    }
  });

  function routeChanged() {
    if (lastRoute === location.href) return;
    lastRoute = location.href;
    const previousKind = currentKind;
    currentKind = pageKind(lastRoute);
    stopFeatures();
    if (previousKind !== currentKind && top) {
      session = crypto.randomUUID();
      void chrome.runtime.sendMessage({ type: 'flash:parent-changed' }).catch(() => {});
      if (!currentKind) {
        panel?.destroy();
        panel = null;
      }
    }
    if (!top) {
      admission++;
      session = '';
      void admit();
    }
    reconcile();
  }

  window.navigation?.addEventListener('currententrychange', routeChanged);
  window.addEventListener('popstate', routeChanged);
  window.addEventListener('hashchange', routeChanged);
  window.addEventListener('pagehide', event => {
    if (!event.isTrusted) return;
    suspended = true;
    admission++;
    if (!top) session = '';
    reconcile();
  });
  window.addEventListener('pageshow', event => {
    if (!event.isTrusted) return;
    if (suspended) {
      suspended = false;
      settings = null;
      void store.refresh();
    }
    routeChanged();
    reconcile();
    void admit();
  });
  document.addEventListener('DOMContentLoaded', () => {
    reconcile();
    void admit();
  }, { once: true });
})();
