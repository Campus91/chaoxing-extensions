(() => {
  'use strict';

  const KEY = 'cx_suite_settings';
  const PROVIDERS = Object.freeze({
    zhipu: 'glm-4-flash',
    deepseek: 'deepseek-chat'
  });
  const CHOICES = Object.freeze({
    courseMode: Object.freeze(['detected', 'nodetect']),
    mouseInterval: Object.freeze([2, 4, 6, 10]),
    autoNextMode: Object.freeze(['taskdone', 'ended', 'off']),
    nextDelay: Object.freeze([1, 1.5, 2.5, 5]),
    speed: Object.freeze([1, 1.25, 1.5, 1.75, 2, 4, 8, 16]),
    quizMode: Object.freeze(['cautious', 'direct']),
    aiProvider: Object.freeze(Object.keys(PROVIDERS))
  });
  const DEFAULTS = Object.freeze({
    enabled: true,
    modSpace: true,
    modGuard: true,
    modBasic: true,
    modQuiz: true,
    modPanel: true,
    mouseSim: true,
    mouseInterval: 4,
    visibilitySpoof: true,
    autoResume: true,
    autoConfirm: true,
    courseMode: 'detected',
    autoNextMode: 'taskdone',
    nextDelay: 2.5,
    autoPlay: true,
    speed: 1,
    muted: true,
    autoQuiz: true,
    quizFill: false,
    autoQuizSubmit: false,
    quizMode: 'cautious',
    aiEnabled: false,
    aiProvider: 'zhipu',
    aiModel: PROVIDERS.zhipu,
    aiWebDoubao: false
  });
  const PRESETS = Object.freeze({
    detected: Object.freeze({ mouseSim: true, visibilitySpoof: true, autoResume: true, autoConfirm: true }),
    nodetect: Object.freeze({ mouseSim: false, visibilitySpoof: false, autoResume: true, autoConfirm: false })
  });

  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function isSetting(key, value) {
    if (!Object.hasOwn(DEFAULTS, key)) return false;
    if (Object.hasOwn(CHOICES, key)) return CHOICES[key].includes(value);
    if (key === 'aiModel') return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(value);
    return typeof value === 'boolean';
  }

  function classifyCourseURL(value) {
    try {
      const url = new URL(value);
      const path = url.pathname;
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          !/^mooc\d*(?:-ans)?\.chaoxing\.com$/i.test(url.hostname)) return '';
      if ([...url.searchParams.keys()].some(key => /^(?:exam|examId|testPaperId|captcha|login)$/i.test(key))) return '';
      if (/^\/(?:mooc-ans\/)?mycourse\/studentstudy\/?$/i.test(path)) return 'course';
      if (/^\/(?:mooc-ans\/)?knowledge\/cards\/?$/i.test(path)) return 'cards';
      if (/^\/ananas\/modules\/video\/index(?:\.html)?\/?$/i.test(path)) return 'player';
      if (/^\/(?:mooc-ans\/)?work\/(?:doHomeWorkNew|doHomeWork|selectWorkQuestion)\/?$/i.test(path) ||
          /^\/ananas\/modules\/(?:quiz|work|video)\/(?:quiz|question|popupquiz)(?:\.html)?\/?$/i.test(path)) return 'quiz';
    } catch { /* Unrecognized document. */ }
    return '';
  }

  async function request(message, fallback = '扩展后台暂时无法响应，请重试') {
    let result;
    try {
      result = await chrome.runtime.sendMessage(message);
    } catch {
      throw new Error(fallback);
    }
    if (!result?.ok) throw new Error(typeof result?.error === 'string' ? result.error : fallback);
    return result;
  }

  function watch(callback) {
    let revision = 0;
    let closed = false;

    async function refresh() {
      if (closed) return null;
      const ticket = ++revision;
      let response;
      try {
        response = await request({ type: 'suite:settings:get' }, '读取设置失败，请重试');
        if (!isRecord(response.settings)) throw new Error('读取设置失败，请重试');
      } catch (error) {
        if (!closed && ticket === revision) callback(null, error.message);
        return null;
      }
      if (!closed && ticket === revision) callback(Object.freeze(response.settings), '');
      return response.settings;
    }

    function onMessage(message, sender) {
      if (message?.type === 'suite:settings:changed' && sender.id === chrome.runtime.id && !sender.tab) {
        void refresh();
      }
    }

    chrome.runtime.onMessage.addListener(onMessage);
    void refresh();
    return {
      refresh,
      async save(patch) {
        if (closed) throw new Error('设置连接已关闭');
        const response = await request({ type: 'suite:settings:set', patch }, '保存设置失败，请重试');
        await refresh();
        return response.settings;
      },
      close() {
        closed = true;
        revision++;
        chrome.runtime.onMessage.removeListener(onMessage);
      }
    };
  }

  async function spaceGet(key, defaultValue) {
    const response = await request({ type: 'suite:space:get', key }, '读取空间资料失败，请重试');
    return response.found ? response.value : defaultValue;
  }

  async function spaceSet(key, value) {
    await request({ type: 'suite:space:set', key, value }, '保存空间资料失败，请重试');
  }

  async function spaceClaim(key, value) {
    const response = await request({ type: 'suite:space:claim', key, value }, '认领旧版空间偏好失败，请重试');
    return response.value;
  }

  globalThis.SuiteSettings = Object.freeze({
    KEY, DEFAULTS, PROVIDERS, CHOICES, PRESETS, isRecord, isSetting, classifyCourseURL,
    request, watch, spaceGet, spaceSet, spaceClaim
  });
})();
