'use strict';

const AI_ENDPOINTS = Object.freeze({
  zhipu: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  deepseek: 'https://api.deepseek.com/chat/completions'
});
const DOUBAO_URL = 'https://www.doubao.com/chat/';
const DOUBAO_MARKER = 'cx-suite-job';
let doubaoRunning = false;

async function boundedText(response, limit) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('Response too large');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function answerAI(message, popup) {
  const { settings, privateRecord } = await readSettings();
  const provider = settings.aiProvider;
  const apiKey = privateRecord.keys[provider];
  if (!popup && !settings.aiEnabled) return denied('API 答案源已关闭');
  if (!apiKey) return denied('请在工具栏保存当前提供商的 API Key');
  const prompt = typeof message.prompt === 'string' ? message.prompt.trim().slice(0, 4_000) : '';
  if (!prompt) return denied('请求内容为空');
  try {
    const body = {
      model: settings.aiModel,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0
    };
    if (provider === 'deepseek') body.thinking = { type: 'disabled' };
    const response = await fetch(AI_ENDPOINTS[provider], {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(25_000)
    });
    if (response.status === 401 || response.status === 403) return denied('提供商拒绝访问，请检查 API Key 和账户权限');
    if (response.status === 429) return denied('提供商请求频率或额度已达上限');
    if (!response.ok) return denied('提供商暂时无法处理请求');
    const data = JSON.parse(await boundedText(response, 256_000));
    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    if (choice?.finish_reason !== 'stop' || typeof content !== 'string' || !content.trim()) {
      return denied('提供商未返回完整答案');
    }
    let text = content.trim();
    for (const key of Object.values(privateRecord.keys)) {
      if (key) text = text.replaceAll(key, '[已隐藏]');
    }
    return { ok: true, text: text.slice(0, 4000) };
  } catch {
    return denied('连接提供商失败或超时');
  }
}

function redirectCategory(url) {
  if (url.hostname === 'mooc1.chaoxing.com' && /^\/(?:mooc-ans\/)?visit\/stucoursemiddle\/?$/i.test(url.pathname)) {
    return 'course';
  }
  if (MOOC_HOST.test(url.hostname) &&
      /^\/(?:mooc-ans\/)?(?:mooc2\/)?work\/(?:task-work|task|taskref|view|doHomeWorkNew|doHomeWork|selectWorkQuestion)\/?$/i.test(url.pathname)) {
    return 'work';
  }
  return '';
}

function validRedirectDestination(category, url) {
  if (!url || url.protocol !== 'https:' || !/^mooc(?:1|2)(?:-ans|-api)?\.chaoxing\.com$/i.test(url.hostname)) return false;
  if (category === 'course') {
    return /^\/(?:mooc-ans\/|mooc2-ans\/)?(?:mycourse\/(?:stu|studentstudy)|visit\/(?:stucourse|stucoursemiddle|interaction))\/?$/i.test(url.pathname);
  }
  if (category === 'work') {
    return /^\/(?:mooc-ans\/|mooc2-ans\/)?(?:mooc2\/)?work\/(?:task-work|task|taskref|view|doHomeWorkNew|doHomeWork|selectWorkQuestion)\/?$/i.test(url.pathname);
  }
  return false;
}

async function fetchSpace(message, context) {
  const { space } = context;
  const method = message.method ?? 'GET';
  const url = chaoxingUrl(message.url, space.href);
  const failed = (error, status = 0) => ({ ok: false, status, text: '', error });
  if (!allowedProxyUrl(url, method, space.origin)) return failed('此空间请求不在允许范围');
  if ((method === 'GET' && message.body != null) ||
      (method === 'POST' && (typeof message.body !== 'string' || message.body.length > 64_000))) {
    return failed('空间请求参数无效');
  }
  const headers = {};
  if (isRecord(message.headers)) {
    for (const [name, value] of Object.entries(message.headers)) {
      const lower = name.toLowerCase();
      if (['accept', 'x-requested-with'].includes(lower) && typeof value === 'string' &&
          value.length <= 120 && !/[\r\n]/.test(value)) headers[lower] = value;
    }
  }
  if (method === 'POST') headers['content-type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
  const category = method === 'GET' ? redirectCategory(url) : '';
  try {
    const response = await fetch(url.href, {
      method,
      headers,
      body: method === 'POST' ? message.body : undefined,
      credentials: 'include',
      redirect: category ? 'follow' : 'manual',
      signal: AbortSignal.timeout(20_000)
    });
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      return failed('学习通要求跳转，请在原版页面登录或打开目标页面', response.status || 302);
    }
    const finalUrl = chaoxingUrl(response.url || url.href);
    if (!finalUrl || ((response.redirected || finalUrl.href !== url.href) &&
        !validRedirectDestination(category, finalUrl))) {
      return failed('学习通跳转至未授权的页面', 302);
    }
    if (!response.ok) return failed('学习通暂时无法返回请求内容', response.status);
    return {
      ok: true,
      status: response.status,
      text: await boundedText(response, 2_000_000),
      finalUrl: finalUrl.href
    };
  } catch {
    return failed('学习通请求失败或超时');
  }
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function doubaoJob(value) {
  const page = webUrl(value);
  if (page?.origin !== 'https://www.doubao.com' || !/^\/chat(?:\/|$)/.test(page.pathname)) return '';
  return page.searchParams.get(DOUBAO_MARKER) || '';
}

async function recoverDoubaoTabs() {
  const tabs = await chrome.tabs.query({ url: [DOUBAO_URL + '*'] });
  await Promise.allSettled(tabs.filter(tab => {
    return !tab.pendingUrl && /^[a-f0-9-]{36}$/.test(doubaoJob(tab.url));
  }).map(tab => chrome.tabs.remove(tab.id)));
}

const doubaoRecovery = recoverDoubaoTabs().catch(() => {});

async function answerDoubao(message, context) {
  const { settings } = await readSettings();
  if (!settings.aiWebDoubao) return denied('豆包网页版已关闭');
  if (doubaoRunning) return denied('已有豆包请求正在处理');
  const question = typeof message.question === 'string' ? message.question.trim().slice(0, 1_200) : '';
  const imageDataUrl = typeof message.imageDataUrl === 'string' ? message.imageDataUrl : '';
  if (!question || imageDataUrl.length > 2_000_000 ||
      (imageDataUrl && !/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(imageDataUrl))) {
    return denied('豆包请求内容无效');
  }

  doubaoRunning = true;
  let tabId;
  const jobId = crypto.randomUUID();
  let expireTimer;
  try {
    await doubaoRecovery;
    const url = new URL(DOUBAO_URL);
    url.searchParams.set(DOUBAO_MARKER, jobId);
    const tab = await chrome.tabs.create({ url: url.href, active: true, windowId: context.tab.windowId });
    tabId = tab.id;
    const deadline = Date.now() + 25_000;
    let ready = false;
    while (!ready && Date.now() < deadline) {
      const page = await chrome.tabs.get(tabId);
      if (page.status === 'complete' && doubaoJob(page.url) !== jobId) return denied('豆包页面要求登录或已离开本次对话');
      if (page.status === 'complete') {
        const probe = await chrome.tabs.sendMessage(tabId, { type: 'cxg-doubao-ping' }, { frameId: 0 }).catch(() => null);
        ready = probe?.ok === true;
      }
      if (!ready) await delay(500);
    }
    if (!ready) return denied('豆包页面加载超时');
    const target = await chrome.tabs.get(tabId);
    if (target.pendingUrl || doubaoJob(target.url) !== jobId) return denied('豆包对话已切换');
    const request = chrome.tabs.sendMessage(tabId, {
      type: 'cxg-doubao-ask', question, imageDataUrl, askId: jobId
    }, { frameId: 0 });
    const timeout = new Promise(resolve => {
      expireTimer = setTimeout(() => resolve(null), 125_000);
    });
    const response = await Promise.race([request, timeout]);
    const completedTab = await chrome.tabs.get(tabId);
    if (!completedTab.pendingUrl && doubaoJob(completedTab.url) === jobId &&
        response?.ok && typeof response.text === 'string' && response.text.trim()) {
      return { ok: true, text: response.text.trim().slice(0, 4000) };
    }
    return denied('豆包未返回完整答案');
  } catch {
    return denied('豆包页面不可用或对话中断');
  } finally {
    clearTimeout(expireTimer);
    if (Number.isInteger(tabId)) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab && !tab.pendingUrl && doubaoJob(tab.url) === jobId) await chrome.tabs.remove(tabId).catch(() => {});
    }
    doubaoRunning = false;
  }
}
