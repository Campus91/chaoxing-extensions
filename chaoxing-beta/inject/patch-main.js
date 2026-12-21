(() => {
  'use strict';
  if (!/^mooc\d*(?:-ans)?\.chaoxing\.com$/i.test(location.hostname) ||
      !/^\/(?:(?:mooc-ans\/)?(?:mycourse\/studentstudy|knowledge\/cards)|ananas\/modules\/video\/index(?:\.html)?)\/?$/i.test(location.pathname)) return;
  if (/(?:exam|login|passport|captcha)/i.test(location.search)) return;

  const owned = new Map();
  function apply(on) {
    if (!on) {
      for (const [key, descriptors] of owned) {
        const current = Object.getOwnPropertyDescriptor(document, key);
        if (!current || current.value !== descriptors.set.value || current.get !== descriptors.set.get) continue;
        if (descriptors.before) Object.defineProperty(document, key, descriptors.before);
        else delete document[key];
      }
      owned.clear();
      return;
    }
    for (const [key, value] of Object.entries({
      hidden: false, webkitHidden: false, visibilityState: 'visible', webkitVisibilityState: 'visible'
    })) {
      if (owned.has(key)) continue;
      const before = Object.getOwnPropertyDescriptor(document, key);
      if (before && !before.configurable) continue;
      const set = { get: () => value, configurable: true };
      Object.defineProperty(document, key, set);
      owned.set(key, { before, set });
    }
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'suite-local-playback' ||
        typeof event.data.visible !== 'boolean') return;
    apply(event.data.visible);
  });
  window.addEventListener('pagehide', () => apply(false));
})();