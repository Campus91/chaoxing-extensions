'use strict';
importScripts('shared/settings.js');

const { KEY, isSetting, normalize, pageKind, COUNTERS } = FlashSettings;
let writes = Promise.resolve();

function setField(key, value, sender) {
  async function applyInTab() {
    try {
      const tabId = sender.tab?.id ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id;
      if (Number.isInteger(tabId)) await chrome.tabs.sendMessage(tabId, { type: 'flash:local-setting', key, value });
    } catch { /* The tab may have no Flash document or may have navigated. */ }
  }
  const next = writes.then(async () => {
    if (value === false) await applyInTab();
    const stored = await chrome.storage.local.get(KEY);
    const settings = normalize(stored[KEY]);
    settings[key] = value;
    await chrome.storage.local.set({ [KEY]: settings });
    if (value === true) await applyInTab();
    return { ok: true };
  });
  writes = next.catch(() => {});
  return next;
}

function isActiveFrame(sender) {
  return Number.isInteger(sender.tab?.id) && Number.isInteger(sender.frameId) &&
    typeof sender.documentId === 'string' &&
    (!sender.documentLifecycle || sender.documentLifecycle === 'active') &&
    !!pageKind(sender.url);
}

function validStats(message) {
  return typeof message.session === 'string' && message.session.length === 36 &&
    Number.isFinite(message.birth) && message.birth > 0 &&
    Number.isSafeInteger(message.seq) && message.seq > 0 &&
    COUNTERS.every(key => Number.isSafeInteger(message.counts?.[key]) && message.counts[key] >= 0) &&
    (message.event === '' || COUNTERS.includes(message.event)) &&
    ['', 'failed'].includes(message.notice);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !message) return;
  let operation;
  const activeFrame = isActiveFrame(sender);
  if (message.type === 'flash:set' && isSetting(message.key, message.value) &&
      (sender.url === chrome.runtime.getURL('popup.html') || (activeFrame && sender.frameId === 0))) {
    operation = setField(message.key, message.value, sender);
  } else if (message.type === 'flash:parent-changed' && sender.frameId === 0 && Number.isInteger(sender.tab?.id)) {
    operation = chrome.tabs.sendMessage(sender.tab.id, { type: 'flash:parent-changed' });
  } else if (activeFrame && sender.frameId > 0 && pageKind(sender.url) === 'player') {
    if (message.type === 'flash:hello') {
      operation = chrome.tabs.sendMessage(sender.tab.id, { type: 'flash:session' }, { frameId: 0 });
    }
    if (message.type === 'flash:report' && validStats(message)) {
      operation = chrome.tabs.sendMessage(sender.tab.id, {
        type: 'flash:collect',
        frameId: sender.frameId, documentId: sender.documentId,
        session: message.session, birth: message.birth, seq: message.seq, counts: message.counts,
        event: message.event, notice: message.notice
      }, { frameId: 0 });
    }
  }
  if (!operation) return;
  operation.then(reply, () => reply({ ok: false }));
  return true;
});
