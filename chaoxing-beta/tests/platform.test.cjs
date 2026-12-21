'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const EXT = 'chrome-extension://suite-test';
const TOP_URL = 'https://mooc1.chaoxing.com/mooc-ans/mycourse/studentstudy?chapterId=3';
const PLAYER_URL = 'https://mooc1.chaoxing.com/ananas/modules/video/index.html';
const SPACE_URL = 'https://i.chaoxing.com/base';
const POPUP = { id: 'suite-test', url: EXT + '/popup.html' };
const CLONE = value => value === undefined ? value : JSON.parse(JSON.stringify(value));
const publicKey = 'cx_suite_settings';

function sender(url, tabUrl = url, frameId = 0) {
  return {
    id: 'suite-test', url, origin: new URL(url).origin, frameId,
    documentId: 'document-' + frameId, documentLifecycle: 'active',
    tab: { id: 19, windowId: 49, url: tabUrl }
  };
}

function signal() {
  const listeners = new Set();
  return {
    listeners,
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    emit: (...args) => { for (const listener of listeners) listener(...args); }
  };
}

function makeWorker(seed = {}, overrides = {}) {
  const disk = CLONE(seed);
  const change = signal();
  const apiCalls = [];
  const network = [];
  let failedStorageWrite = false;
  const area = (data, name) => ({
    async setAccessLevel(arg) { apiCalls.push(['storage-access', name, arg.accessLevel]); },
    async get(keys) {
      if (keys == null) return CLONE(data);
      return Object.fromEntries([keys].flat().filter(key => Object.hasOwn(data, key)).map(key => [key, CLONE(data[key])]));
    },
    async set(values) {
      if (failedStorageWrite) {
        failedStorageWrite = false;
        throw new Error('injected storage fault');
      }
      const differences = {};
      for (const [key, value] of Object.entries(CLONE(values))) {
        differences[key] = { oldValue: data[key], newValue: value };
        data[key] = value;
      }
      change.emit(differences, name);
    },
    async remove(key) { delete data[key]; }
  });

  const chrome = {
    storage: { local: area(disk, 'local'), session: area({}, 'session'), onChanged: change },
    runtime: {
      id: POPUP.id, getURL: file => EXT + '/' + file, onMessage: signal(),
      async sendMessage(message) { apiCalls.push(['extension-message', CLONE(message)]); }
    },
    tabs: {
      onActivated: signal(), onUpdated: signal(), onRemoved: signal(),
      async query() { return []; },
      async get(id) { return { id, windowId: 49, active: true, url: TOP_URL }; },
      async sendMessage(...args) { apiCalls.push(['tab-message', ...CLONE(args)]); },
      async create(arg) { apiCalls.push(['create-tab', arg]); return { id: 20, windowId: 49, url: arg.url }; },
      async update(...args) { apiCalls.push(['update-tab', ...args]); },
      async remove(id) { apiCalls.push(['remove-tab', id]); },
      async captureVisibleTab(...args) {
        apiCalls.push(['capture', ...args]);
        return 'data:image/png;base64,eA==';
      },
      ...overrides.tabs
    },
    windows: {
      onFocusChanged: signal(),
      async get(id) { return { id, focused: true }; },
      async update(...args) { apiCalls.push(['update-window', ...args]); },
      ...overrides.windows
    },
    notifications: {
      onClicked: signal(), onClosed: signal(),
      async create(id, options) {
        apiCalls.push(['notification', id, options.title]);
        if (overrides.notify) await overrides.notify();
      },
      async clear() { return true; }
    }
  };

  const context = vm.createContext({
    chrome, URL, TextDecoder, AbortSignal, crypto: webcrypto, Date, btoa,
    setTimeout(fn, wait) { return setTimeout(fn, wait).unref(); },
    clearTimeout,
    async fetch(url, options) {
      network.push([url, options]);
      if (overrides.fetch) return overrides.fetch(url, options);
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'A' } }] }));
    },
    async createImageBitmap() { return { width: 800, height: 600, close() {} }; },
    OffscreenCanvas: class {
      constructor(width, height) { apiCalls.push(['canvas', width, height]); }
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return new Blob(['clip']); }
    }
  });
  function execute(file) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
  }
  context.importScripts = (...files) => files.forEach(execute);
  execute('background.js');

  async function send(message, source = POPUP) {
    const listener = [...chrome.runtime.onMessage.listeners][0];
    return new Promise(resolve => {
      const asyncReply = listener(message, source, value => resolve(CLONE(value)));
      if (!asyncReply) resolve(undefined);
    });
  }

  return { send, disk, apiCalls, network, chrome, context, failWrite() { failedStorageWrite = true; } };
}

test('manifest preserves the script order and needs only activeTab for screenshots', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.version, '1.2.0');
  assert.ok(manifest.permissions.includes('activeTab'));
  assert.equal(manifest.permissions.includes('debugger'), false);
  assert.equal(manifest.permissions.includes('tabs'), false);
  assert.deepEqual(manifest.content_scripts[1].js, [
    'shared/settings.js', 'features.js', 'panel.js', 'content.js', 'quiz.js', 'revamp.js'
  ]);
});

test('v1.1 settings migrate without resetting valid values or exposing the API key', async () => {
  const mock = makeWorker({ [publicKey]: {
    enabled: false, speed: '4', nextDelay: 5, courseMode: 'nodetect', mouseSim: true,
    quizMode: 'direct', autoQuizSubmit: true, aiProvider: 'deepseek',
    aiApiKey: 'fake-deepseek-key', aiModel: 'deepseek-custom'
  } });
  const { settings } = await mock.send({ type: 'suite:settings:get' });
  assert.equal(settings.enabled, false);
  assert.equal(settings.speed, 4);
  assert.equal(settings.nextDelay, 5);
  assert.equal(settings.courseMode, 'nodetect');
  assert.equal(settings.mouseSim, true);
  assert.equal(settings.quizMode, 'cautious');
  assert.equal(settings.autoQuizSubmit, true);
  assert.equal(settings.aiConfigured, true);
  assert.equal(settings.aiModel, 'deepseek-custom');
  assert.equal(JSON.stringify(settings).includes('fake-deepseek-key'), false);
  assert.equal(Object.hasOwn(mock.disk[publicKey], 'aiApiKey'), false);
  assert.deepEqual(mock.apiCalls[0], ['storage-access', 'local', 'TRUSTED_CONTEXTS']);
  assert.ok(mock.apiCalls.filter(([type]) => type === 'extension-message').every(([, message]) =>
    Object.keys(message).length === 1 && message.type === 'suite:settings:changed'));
});

test('concurrent partial settings writes do not discard another control and storage errors recover', async () => {
  const mock = makeWorker();
  const top = sender(TOP_URL);
  await mock.send({ type: 'suite:settings:get' });
  const writes = await Promise.all([
    mock.send({ type: 'suite:settings:set', patch: { speed: 4 } }),
    mock.send({ type: 'suite:settings:set', patch: { nextDelay: 5 } }, top)
  ]);
  assert.ok(writes.every(write => write.ok));
  assert.equal(mock.disk[publicKey].speed, 4);
  assert.equal(mock.disk[publicKey].nextDelay, 5);
  mock.failWrite();
  assert.equal((await mock.send({ type: 'suite:settings:set', patch: { speed: 8 } }, top)).ok, false);
  assert.equal((await mock.send({ type: 'suite:settings:set', patch: { muted: false } }, top)).ok, true);
  assert.equal(mock.disk[publicKey].speed, 4);
  assert.equal(mock.disk[publicKey].muted, false);
  assert.equal((await mock.send({ type: 'suite:settings:set', patch: { nextDelay: 2 } })).ok, false);
});

test('direct mode requires explicit popup consent and persists only that consent', async () => {
  const mock = makeWorker();
  const direct = { type: 'suite:settings:direct', confirmed: true };
  assert.equal((await mock.send({ type: 'suite:settings:set', patch: { quizMode: 'direct' } })).ok, false);
  assert.equal((await mock.send(direct, sender(TOP_URL))).ok, false);
  assert.equal((await mock.send({ ...direct, confirmed: false })).ok, false);
  assert.equal((await mock.send(direct)).settings.quizMode, 'direct');
  const restarted = makeWorker(mock.disk);
  assert.equal((await restarted.send({ type: 'suite:settings:get' })).settings.quizMode, 'direct');
  assert.equal((await restarted.send({ type: 'suite:settings:set', patch: { quizMode: 'cautious' } }, sender(TOP_URL))).ok, true);
  assert.equal((await restarted.send({ type: 'suite:settings:get' })).settings.quizMode, 'cautious');
});

test('AI uses the saved provider and provider-specific credentials with fixed POST requests', async () => {
  const mock = makeWorker();
  await mock.send({ type: 'suite:settings:key', provider: 'zhipu', value: 'fake-zhipu' });
  await mock.send({ type: 'suite:settings:model', provider: 'zhipu', value: 'glm-test' });
  await mock.send({ type: 'suite:settings:key', provider: 'deepseek', value: 'fake-deepseek' });
  await mock.send({ type: 'suite:settings:set', patch: { aiProvider: 'deepseek' } });
  await mock.send({ type: 'suite:settings:model', provider: 'deepseek', value: 'deepseek-test' });
  assert.equal((await mock.send({ type: 'ai', prompt: 'fake', apiKey: 'forged', endpoint: 'https://other.test' })).text, 'A');
  assert.equal(mock.network[0][0], 'https://api.deepseek.com/chat/completions');
  assert.equal(mock.network[0][1].headers.Authorization, 'Bearer fake-deepseek');
  assert.equal(JSON.parse(mock.network[0][1].body).model, 'deepseek-test');
  assert.equal(mock.network[0][1].redirect, 'error');
  const restored = await mock.send({ type: 'suite:settings:set', patch: { aiProvider: 'zhipu' } });
  assert.equal(restored.settings.aiModel, 'glm-test');
  assert.equal(restored.settings.aiConfigured, true);
  assert.equal((await mock.send({ type: 'ai', prompt: 'fake' }, sender(PLAYER_URL, TOP_URL, 2))).ok, false);
  assert.equal(mock.network.length, 1);
});

test('AI ignores partial output and redacts credentials echoed in completed content', async () => {
  let finished = false;
  const mock = makeWorker({}, {
    fetch: async () => new Response(JSON.stringify({ choices: [{
      finish_reason: finished ? 'stop' : 'length',
      message: { content: 'fake-api-key', reasoning_content: 'B' }
    }] }))
  });
  await mock.send({ type: 'suite:settings:key', provider: 'zhipu', value: 'fake-api-key' });
  assert.equal((await mock.send({ type: 'ai', prompt: 'fake' })).ok, false);
  finished = true;
  assert.equal((await mock.send({ type: 'ai', prompt: 'fake' })).text, '[已隐藏]');
});

test('course event routing attaches browser frame identity and blocks unknown pages and frame broadcasts', async () => {
  const mock = makeWorker();
  const report = { type: 'suite:event', event: { kind: 'hello', frameId: 1000 } };
  const sub = sender(PLAYER_URL, TOP_URL, 3);
  assert.equal((await mock.send(report, sub)).ok, true);
  assert.deepEqual(mock.apiCalls.find(([type]) => type === 'tab-message'), ['tab-message', 19, {
    type: 'suite:event', event: report.event, frameId: 3, documentId: 'document-3'
  }, { frameId: 0 }]);
  assert.equal((await mock.send(report, sender(PLAYER_URL, 'https://mooc1.chaoxing.com/exam/index', 3))).ok, false);
  assert.equal((await mock.send(report, sender('https://mooc1.chaoxing.com/unknown', TOP_URL, 3))).ok, false);
  const broadcast = { type: 'suite:broadcast', event: { kind: 'context' } };
  assert.equal((await mock.send(broadcast, sub)).ok, false);
  assert.equal((await mock.send(broadcast, sender(TOP_URL))).ok, true);
});

test('space keys keep account data separate and the legacy claim is atomic', async () => {
  const mock = makeWorker();
  const space = sender(SPACE_URL);
  const ownerKey = 'cxr.legacyOwner.v1';
  const keyA = 'cxr.courseOrder.v1.i.chaoxing.com%7C1234';
  const keyB = 'cxr.courseOrder.v1.i.chaoxing.com%7C4321';
  const values = await Promise.all([
    mock.send({ type: 'suite:space:claim', key: ownerKey, value: 'i.chaoxing.com|1234' }, space),
    mock.send({ type: 'suite:space:claim', key: ownerKey, value: 'i.chaoxing.com|4321' }, space)
  ]);
  assert.equal(values[0].value, values[1].value);
  assert.equal((await mock.send({ type: 'suite:space:set', key: keyA, value: ['a'] }, space)).ok, true);
  assert.equal((await mock.send({ type: 'suite:space:get', key: keyB }, space)).found, false);
  assert.deepEqual((await mock.send({ type: 'suite:space:get', key: keyA }, space)).value, ['a']);
  assert.equal((await mock.send({ type: 'suite:space:get', key: keyA }, sender(TOP_URL))).ok, false);
  assert.equal((await mock.send({ type: 'suite:space:get', key: 'cx_suite_private_v1' }, space)).ok, false);
  assert.equal((await mock.send({ type: 'suite:space:set', key: ownerKey, value: 'forged' }, space)).ok, false);
});

test('space follows only supported GET redirect routes and validates their final URLs', async () => {
  let target = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?cpi=42';
  const mock = makeWorker({}, {
    async fetch(url) {
      const reply = new Response('example');
      if (url.includes('stucoursemiddle')) {
        Object.defineProperties(reply, { url: { value: target }, redirected: { value: true } });
      }
      return reply;
    }
  });
  const space = sender(SPACE_URL);
  const request = { type: 'CX_FETCH', url: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseId=1' };
  assert.equal((await mock.send(request, space)).finalUrl, target);
  assert.equal(mock.network[0][1].redirect, 'follow');
  target = 'https://passport2.chaoxing.com/login';
  assert.equal((await mock.send(request, space)).ok, false);
  target = 'https://foreign.example/visit/stucourse';
  assert.equal((await mock.send(request, space)).ok, false);
  const post = { type: 'CX_FETCH', method: 'POST', url: 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/courselistdata', body: 'page=1' };
  assert.equal((await mock.send(post, space)).ok, true);
  assert.equal(mock.network.at(-1)[1].redirect, 'manual');
  assert.equal((await mock.send({ ...post, method: 'DELETE' }, space)).ok, false);
  assert.equal((await mock.send({ ...post, url: 'https://mooc2-ans.chaoxing.com/unrelated' }, space)).ok, false);
  assert.equal((await mock.send(post, sender(TOP_URL))).ok, false);
  assert.equal(mock.network.length, 4);
});

test('screenshots use the visible target window and reject switch races and invalid regions', async () => {
  let jump = false;
  const mock = makeWorker({}, {
    fetch: url => new Response(url),
    tabs: {
      async captureVisibleTab(windowId) {
        assert.equal(windowId, 49);
        if (jump) mock.chrome.tabs.onActivated.emit({ windowId: 49, tabId: 21 });
        return 'data:image/png;base64,eA==';
      }
    }
  });
  await mock.send({ type: 'suite:settings:set', patch: { aiWebDoubao: true } });
  const request = { type: 'shot', rect: {
    x: -10, y: 20, w: 50, h: 40, viewportWidth: 400, viewportHeight: 300
  } };
  const sub = sender(PLAYER_URL, TOP_URL, 3);
  assert.equal((await mock.send(request, sub)).ok, true);
  assert.deepEqual(mock.apiCalls.find(([type]) => type === 'canvas'), ['canvas', 80, 80]);
  assert.equal((await mock.send({ ...request, rect: { ...request.rect, x: 500 } }, sub)).ok, false);
  jump = true;
  assert.equal((await mock.send(request, sub)).ok, false);
});

test('notification response waits for the asynchronous notifications API', async () => {
  let release;
  const mock = makeWorker({}, { notify: () => new Promise(resolve => { release = resolve; }) });
  let done = false;
  const result = mock.send({ type: 'notify', title: '已完成' }, sender(TOP_URL)).then(value => {
    done = true;
    return value;
  });
  await new Promise(setImmediate);
  assert.equal(done, false);
  release();
  assert.equal((await result).ok, true);
});

test('Doubao asks once and avoids closing a tab after it has been navigated by the user', async () => {
  let page;
  let asks = 0;
  const closed = [];
  const mock = makeWorker({}, { tabs: {
    async create(options) { page = options.url; return { id: 30 }; },
    async get(id) { return { id, url: page, status: 'complete' }; },
    async sendMessage(id, message) {
      if (message.type === 'cxg-doubao-ping') return { ok: true };
      if (message.type === 'cxg-doubao-ask') {
        asks++;
        page = 'https://www.doubao.com/chat/user-page';
        return { ok: true, text: 'A' };
      }
    },
    async remove(id) { closed.push(id); }
  } });
  await mock.send({ type: 'suite:settings:set', patch: { aiWebDoubao: true } });
  const result = await mock.send({ type: 'ai-web', question: '虚构问题' }, sender(PLAYER_URL, TOP_URL, 3));
  assert.equal(result.ok, false);
  assert.equal(asks, 1);
  assert.deepEqual(closed, []);
});
