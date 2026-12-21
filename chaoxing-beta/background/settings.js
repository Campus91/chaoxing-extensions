'use strict';

const { KEY, DEFAULTS, PRESETS, PROVIDERS, isRecord, isSetting } = SuiteSettings;
const SECURE_KEY = 'cx_suite_private_v1';
const SPACE_KEY = /^cxr\.(?:courseOrder|hiddenCourses|ui|cache\.(?:works|msg)|msgLinks|profile|chapterCourses|deadlineExact)\.v1(?:\.(.+))?$/;
const LEGACY_OWNER_KEY = 'cxr.legacyOwner.v1';
let settingsQueue = Promise.resolve();
let initialization;

function safeCredential(value) {
  if (typeof value !== 'string') return '';
  const key = value.trim();
  return /^[\x21-\x7e]{1,1024}$/.test(key) ? key : '';
}

function normalizedRecords(stored) {
  const raw = isRecord(stored[KEY]) ? stored[KEY] : {};
  const privateRecord = isRecord(stored[SECURE_KEY]) ? stored[SECURE_KEY] : {};
  const savedModels = isRecord(privateRecord.models) ? privateRecord.models : {};
  const savedKeys = isRecord(privateRecord.keys) ? privateRecord.keys : {};
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    let value = raw[key];
    if (typeof DEFAULTS[key] === 'number' && typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
      value = Number(value);
    }
    if (isSetting(key, value)) settings[key] = value;
  }
  const provider = settings.aiProvider;
  const keys = Object.fromEntries(Object.keys(PROVIDERS).map(name => [name, safeCredential(savedKeys[name])]));
  if (!Object.hasOwn(stored, SECURE_KEY)) keys[provider] = safeCredential(raw.aiApiKey);
  const models = { ...PROVIDERS };
  for (const name of Object.keys(PROVIDERS)) {
    const currentModel = typeof raw.aiModel === 'string' ? raw.aiModel.trim() : '';
    const model = name === provider && isSetting('aiModel', currentModel) ? currentModel : savedModels[name];
    if (isSetting('aiModel', model) && !Object.values(keys).includes(model)) models[name] = model;
  }

  const directConfirmed = raw.quizMode === 'direct' && privateRecord.directConfirmed === true;
  settings.quizMode = directConfirmed ? 'direct' : 'cautious';
  settings.aiModel = models[provider];
  return { settings, privateRecord: { keys, models, directConfirmed } };
}

function initializeStorage() {
  if (!initialization) {
    initialization = (async () => {
      await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
      if (chrome.storage.session) await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
      const stored = await chrome.storage.local.get([KEY, SECURE_KEY]);
      const { settings, privateRecord } = normalizedRecords(stored);
      if (JSON.stringify(stored[KEY]) !== JSON.stringify(settings) ||
          JSON.stringify(stored[SECURE_KEY]) !== JSON.stringify(privateRecord)) {
        await persistSettings(settings, privateRecord);
      }
    })().catch(error => {
      initialization = undefined;
      throw error;
    });
  }
  return initialization;
}

function persistSettings(settings, privateRecord) {
  return chrome.storage.local.set({ [KEY]: settings, [SECURE_KEY]: privateRecord });
}

function serialWrite(operation) {
  const work = settingsQueue.then(initializeStorage).then(operation);
  settingsQueue = work.catch(() => {});
  return work;
}

async function readSettings() {
  await initializeStorage();
  return normalizedRecords(await chrome.storage.local.get([KEY, SECURE_KEY]));
}

function publicSettings({ settings, privateRecord }) {
  return { ...settings, aiConfigured: Boolean(privateRecord.keys[settings.aiProvider]) };
}

async function updateSettings(patch, directConsent = false) {
  if (!isRecord(patch) || !Object.keys(patch).length ||
      Object.entries(patch).some(([key, value]) => !isSetting(key, value)) ||
      (patch.quizMode === 'direct' && !directConsent)) {
    return { ok: false, error: '设置无效。请通过工具栏确认直接提交' };
  }
  return serialWrite(async () => {
    const { settings: before, privateRecord } = await readSettings();
    const preset = Object.hasOwn(patch, 'courseMode') ? PRESETS[patch.courseMode] : {};
    const settings = { ...before, ...preset, ...patch };
    if (Object.hasOwn(patch, 'aiModel')) {
      if (Object.values(privateRecord.keys).some(key => key && key === patch.aiModel)) {
        return { ok: false, error: '请在 API Key 输入框中保存密钥' };
      }
      privateRecord.models[settings.aiProvider] = patch.aiModel;
    }
    settings.aiModel = privateRecord.models[settings.aiProvider];
    privateRecord.directConfirmed = settings.quizMode === 'direct';
    await persistSettings(settings, privateRecord);
    return { ok: true, settings: publicSettings({ settings, privateRecord }) };
  });
}

async function saveProviderModel(provider, value) {
  if (!Object.hasOwn(PROVIDERS, provider) || !isSetting('aiModel', value)) return { ok: false, error: '模型名称无效' };
  return serialWrite(async () => {
    const { settings, privateRecord } = await readSettings();
    if (Object.values(privateRecord.keys).some(key => key && key === value)) {
      return { ok: false, error: '请在 API Key 输入框中保存密钥' };
    }
    privateRecord.models[provider] = value;
    settings.aiModel = privateRecord.models[settings.aiProvider];
    await persistSettings(settings, privateRecord);
    return { ok: true, settings: publicSettings({ settings, privateRecord }) };
  });
}

async function saveCredential(provider, value) {
  if (!Object.hasOwn(PROVIDERS, provider) || typeof value !== 'string' ||
      (value !== '' && !safeCredential(value))) return { ok: false, error: 'API Key 格式无效' };
  return serialWrite(async () => {
    const { settings, privateRecord } = await readSettings();
    const key = safeCredential(value);
    privateRecord.keys[provider] = key;
    for (const name of Object.keys(PROVIDERS)) {
      if (key && privateRecord.models[name] === key) privateRecord.models[name] = PROVIDERS[name];
    }
    settings.aiModel = privateRecord.models[settings.aiProvider];
    await persistSettings(settings, privateRecord);
    return { ok: true, settings: publicSettings({ settings, privateRecord }) };
  });
}

function accountOwner(value, spaceUrl) {
  if (typeof value !== 'string') return false;
  const split = value.indexOf('|');
  return split > 0 && value.slice(0, split) === spaceUrl.hostname &&
    /^[a-z0-9_-]{1,120}$/i.test(value.slice(split + 1));
}

function allowedSpaceKey(key, spaceUrl) {
  if (typeof key !== 'string' || key.length > 320) return false;
  if (key === LEGACY_OWNER_KEY) return true;
  const match = SPACE_KEY.exec(key);
  if (!match) return false;
  if (!match[1]) return true;
  try { return accountOwner(decodeURIComponent(match[1]), spaceUrl); } catch { return false; }
}

async function spaceData(message, spaceUrl) {
  const { type, key, value } = message;
  if (!allowedSpaceKey(key, spaceUrl)) return { ok: false, error: '空间存储键无效' };
  if (type === 'suite:space:get') {
    await initializeStorage();
    const stored = await chrome.storage.local.get(key);
    return { ok: true, found: Object.hasOwn(stored, key), value: stored[key] };
  }
  if (type === 'suite:space:claim') {
    if (key !== LEGACY_OWNER_KEY || !accountOwner(value, spaceUrl)) return { ok: false, error: '账号身份无效' };
    return serialWrite(async () => {
      const stored = await chrome.storage.local.get(LEGACY_OWNER_KEY);
      if (stored[LEGACY_OWNER_KEY]) return { ok: true, value: stored[LEGACY_OWNER_KEY] };
      await chrome.storage.local.set({ [LEGACY_OWNER_KEY]: value });
      return { ok: true, value };
    });
  }
  if (key === LEGACY_OWNER_KEY || value === undefined || JSON.stringify(value).length > 2_000_000) {
    return { ok: false, error: '空间数据无效或超出大小限制' };
  }
  return serialWrite(async () => {
    await chrome.storage.local.set({ [key]: value });
    return { ok: true };
  });
}
