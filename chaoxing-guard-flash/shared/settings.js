(() => {
  'use strict';
  const KEY = 'cx_flash_settings';
  const INTERVALS = Object.freeze([2, 4, 6, 10]);
  const DEFAULTS = Object.freeze({
    enabled: true, mouseSim: true, mouseInterval: 4,
    visibilitySpoof: true, autoResume: true, autoConfirm: true
  });

  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  function normalize(value) {
    if (value === undefined) return { ...DEFAULTS };
    const input = record(value) ? value : { enabled: false };
    return Object.fromEntries(Object.entries(DEFAULTS).map(([key, fallback]) => [
      key, key === 'mouseInterval' ? (INTERVALS.includes(input[key]) ? input[key] : fallback)
        : Object.hasOwn(input, key) ? input[key] === true : fallback
    ]));
  }

  function isSetting(key, value) {
    if (typeof key !== 'string' || !Object.hasOwn(DEFAULTS, key)) return false;
    return key === 'mouseInterval' ? INTERVALS.includes(value) : typeof value === 'boolean';
  }

  function pageKind(url) {
    try {
      const { protocol, hostname, pathname, search } = new URL(url);
      if (!['http:', 'https:'].includes(protocol) ||
          !/^mooc\d*(?:-ans)?\.chaoxing\.com$/i.test(hostname) ||
          /(?:exam|login|passport|pay|captcha)/i.test(pathname + search)) return '';
      if (/^\/(?:mooc-ans\/)?mycourse\/studentstudy\/?$/i.test(pathname)) return 'course';
      if (/^\/ananas\/modules\/video\/index(?:\.html)?\/?$/i.test(pathname)) return 'player';
    } catch { /* Non-HTTP frame. */ }
    return '';
  }

  const COUNTERS = Object.freeze(['mouseMoves', 'resumed', 'confirmed']);
  const zeroCounts = () => Object.fromEntries(COUNTERS.map(key => [key, 0]));

  function createStats() {
    const sources = new Map();
    const totals = zeroCounts();
    return {
      add(snapshot) {
        const old = sources.get(snapshot.frameId);
        const same = old?.documentId === snapshot.documentId;
        if (old && !same && old.birth >= snapshot.birth) return false;
        if ((!old && sources.size >= 2048) || (same && old.seq >= snapshot.seq)) return false;
        if (same && COUNTERS.some(key => snapshot.counts[key] < old.counts[key])) return false;
        for (const key of COUNTERS) totals[key] += snapshot.counts[key] - (same ? old.counts[key] : 0);
        sources.set(snapshot.frameId, snapshot);
        return true;
      },
      totals: () => ({ ...totals })
    };
  }

  function watch(callback) {
    let revision = 0;
    let current;
    function publish(value) {
      current = normalize(value);
      callback(current, '');
    }
    async function refresh() {
      const read = ++revision;
      try {
        const stored = await chrome.storage.local.get(KEY);
        if (read === revision) publish(stored[KEY]);
      } catch {
        if (read === revision) callback(null, '读取设置失败');
      }
    }
    function changed(changes, area) {
      if (area !== 'local' || !Object.hasOwn(changes, KEY)) return;
      revision++;
      publish(changes[KEY].newValue);
    }
    chrome.storage.onChanged.addListener(changed);
    void refresh();

    return {
      refresh,
      async save(key, value) {
        if (!isSetting(key, value)) throw new Error('设置值无效');
        try {
          const result = await chrome.runtime.sendMessage({ type: 'flash:set', key, value });
          if (!result?.ok) throw new Error('保存失败');
        } finally {
          // Use the committed value if the worker replied late or shut down.
          await refresh();
        }
        if (!current || current[key] !== value) throw new Error('设置已在另一处更新');
      },
      close() {
        revision++;
        chrome.storage.onChanged.removeListener(changed);
      }
    };
  }

  globalThis.FlashSettings = Object.freeze({ KEY, DEFAULTS, INTERVALS, normalize, isSetting, pageKind, COUNTERS, zeroCounts, createStats, watch });
})();
