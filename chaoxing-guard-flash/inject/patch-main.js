(() => {
  'use strict';
  if (globalThis.__CXF_VISIBILITY__) return;
  globalThis.__CXF_VISIBILITY__ = true;

  const nativeDefine = Object.defineProperty;
  const nativeDescriptor = Object.getOwnPropertyDescriptor;
  const installed = new Map();

  function restore() {
    for (const [key, { before, descriptor }] of installed) {
      const current = nativeDescriptor(document, key);
      if (!current || current.configurable !== true ||
          (descriptor.get ? current.get !== descriptor.get : current.value !== descriptor.value)) continue;
      if (before) nativeDefine(document, key, before);
      else Reflect.deleteProperty(document, key);
    }
    installed.clear();
  }

  function apply() {
    if (installed.size) return;
    const changes = {
      hidden: false, visibilityState: 'visible', hasFocus: () => true
    };
    if ('webkitHidden' in document) changes.webkitHidden = false;
    if ('webkitVisibilityState' in document) changes.webkitVisibilityState = 'visible';

    try {
      for (const [key, value] of Object.entries(changes)) {
        const before = nativeDescriptor(document, key);
        // A page or another extension already owns this property.
        if (before) throw new Error('Existing document property');
        const descriptor = key === 'hasFocus'
          ? { value, writable: true, configurable: true }
          : { get: () => value, configurable: true };
        nativeDefine(document, key, descriptor);
        installed.set(key, { before, descriptor });
      }
    } catch {
      restore();
    }
  }

  window.addEventListener('message', event => {
    const { data } = event;
    if (event.source !== window || event.origin !== location.origin ||
        data?.type !== 'cx-flash:visibility' || typeof data.enabled !== 'boolean') return;
    if (data.enabled) apply();
    else restore();
  });
  window.addEventListener('pagehide', event => { if (event.isTrusted) restore(); });
})();
