'use strict';

importScripts('shared/settings.js', 'background/settings.js', 'background/policy.js',
  'background/network.js', 'background/screenshot.js');

const NOTIFICATION_PREFIX = 'suite-notice:';
const recognizedMessages = new Set([
  'suite:settings:get', 'suite:settings:set', 'suite:settings:direct', 'suite:settings:key', 'suite:settings:model',
  'suite:space:get', 'suite:space:set', 'suite:space:claim', 'suite:event', 'suite:broadcast',
  'CX_FETCH', 'OPEN_TAB', 'FOCUS_OR_OPEN_SPACE', 'notify', 'ai', 'ai-web', 'shot', 'ocr', 'tprepare', 'tclick'
]);

function denied(error = '此页面没有请求权限') {
  return { ok: false, error };
}

void initializeStorage().catch(() => {});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || (!Object.hasOwn(changes, KEY) && !Object.hasOwn(changes, SECURE_KEY))) return;
  void announceSettings();
});

async function announceSettings() {
  const message = { type: 'suite:settings:changed' };
  void chrome.runtime.sendMessage(message).catch(() => {});
  const tabs = await chrome.tabs.query({ url: CX_MATCH }).catch(() => []);
  await Promise.allSettled(tabs.map(tab => chrome.tabs.sendMessage(tab.id, message)));
}

async function notifyCourse(message, tab) {
  const id = NOTIFICATION_PREFIX + crypto.randomUUID();
  const expires = Date.now() + 120_000;
  await chrome.storage.session.set({ [id]: { tabId: tab.id, expires } });
  try {
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: (typeof message.title === 'string' && message.title.trim().slice(0, 60)) || '学习通全能助手 Beta',
      message: (typeof message.message === 'string' && message.message.trim().slice(0, 300)) || '课程状态已更新',
      priority: 1
    });
  } catch {
    await chrome.storage.session.remove(id).catch(() => {});
    return denied('系统通知发送失败，请检查浏览器与系统通知设置');
  }
  setTimeout(() => { void clearNotification(id); }, 120_000);
  return { ok: true };
}

async function clearNotification(id) {
  await Promise.allSettled([chrome.notifications.clear(id), chrome.storage.session.remove(id)]);
}

async function cleanNotifications() {
  const records = await chrome.storage.session.get(null);
  const expired = Object.keys(records).filter(id =>
    id.startsWith(NOTIFICATION_PREFIX) && records[id]?.expires <= Date.now());
  await Promise.allSettled(expired.map(clearNotification));
}

void cleanNotifications().catch(() => {});

chrome.notifications.onClosed.addListener(id => {
  if (id.startsWith(NOTIFICATION_PREFIX)) void chrome.storage.session.remove(id).catch(() => {});
});
chrome.notifications.onClicked.addListener(id => {
  if (!id.startsWith(NOTIFICATION_PREFIX)) return;
  void (async () => {
    const record = (await chrome.storage.session.get(id))[id];
    await clearNotification(id);
    if (!record || record.expires <= Date.now()) return;
    const tab = await chrome.tabs.get(record.tabId);
    if (COURSE(tab.url) !== 'course') return;
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  })().catch(() => {});
});

async function openSpace() {
  const url = 'https://i.chaoxing.com/';
  const tabs = await chrome.tabs.query({ url: url + '*' });
  const tab = tabs.find(candidate => spacePage(chaoxingUrl(candidate.url)));
  if (tab) {
    try {
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return { ok: true };
    } catch { /* The tab may have closed after the query. */ }
  }
  await chrome.tabs.create({ url });
  return { ok: true };
}

async function routeMessage(message, sender) {
  const context = senderContext(sender);
  const { popup, space, course, top, tab } = context;
  switch (message.type) {
    case 'suite:settings:get':
      return (popup || space || course) ? { ok: true, settings: publicSettings(await readSettings()) } : denied();
    case 'suite:settings:set':
      return (popup || space || (course && top)) ? updateSettings(message.patch) : denied();
    case 'suite:settings:direct':
      return popup && message.confirmed === true ? updateSettings({ quizMode: 'direct' }, true) : denied();
    case 'suite:settings:model':
      return popup ? saveProviderModel(message.provider, message.value) : denied();
    case 'suite:settings:key':
      return popup ? saveCredential(message.provider, message.value) : denied();
    case 'suite:space:get':
    case 'suite:space:set':
    case 'suite:space:claim':
      return space ? spaceData(message, space) : denied();
    case 'FOCUS_OR_OPEN_SPACE':
      return popup ? openSpace() : denied();
    case 'OPEN_TAB': {
      if (!space) return denied();
      const url = chaoxingUrl(message.url, space.href);
      if (!url || url.protocol !== 'https:') return denied('仅支持打开学习通 HTTPS 页面');
      await chrome.tabs.create({ url: url.href });
      return { ok: true };
    }
    case 'CX_FETCH': {
      if (!space) return denied();
      const { settings } = await readSettings();
      return settings.enabled && settings.modSpace ? fetchSpace(message, context) : denied('空间重构已关闭');
    }
    case 'suite:event':
      if (!course || !isEvent(message.event)) return denied();
      void chrome.tabs.sendMessage(tab.id, {
        type: 'suite:event', event: message.event,
        frameId: sender.frameId, documentId: sender.documentId
      }, { frameId: 0 }).catch(() => {});
      return { ok: true };
    case 'suite:broadcast':
      if (!course || !top || !isEvent(message.event)) return denied();
      void chrome.tabs.sendMessage(tab.id, { type: 'suite:broadcast', event: message.event }).catch(() => {});
      return { ok: true };
    case 'tprepare':
    case 'tclick':
      return denied('请在课程页面手动完成这项操作');
    case 'notify': {
      if (!course || !top) return denied();
      const { settings } = await readSettings();
      return settings.enabled && settings.modBasic ? notifyCourse(message, tab) : denied('课程播放模块已关闭');
    }
    case 'ai':
    case 'ai-web':
    case 'shot':
    case 'ocr': {
      if (popup && message.type === 'ai') return answerAI(message, true);
      if (!course) return denied();
      const { settings } = await readSettings();
      if (!settings.enabled || !settings.modQuiz || (!settings.autoQuiz && !settings.quizFill)) {
        return denied('答题功能已关闭');
      }
      if (message.type === 'ai') return answerAI(message, false);
      if (message.type === 'ai-web') return answerDoubao(message, context);
      if (message.type === 'ocr') return recognizeOCR(message, context);
      return settings.aiWebDoubao ? captureClip(message, context) : denied('豆包网页版已关闭');
    }
    default:
      return denied();
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isRecord(message) || !recognizedMessages.has(message.type)) return undefined;
  routeMessage(message, sender).then(sendResponse, () => {
    const saving = ['suite:settings:set', 'suite:settings:direct', 'suite:settings:key', 'suite:settings:model'].includes(message.type);
    sendResponse(denied(saving ? '保存设置失败，请重试' : '请求失败，请重试'));
  });
  return true;
});
