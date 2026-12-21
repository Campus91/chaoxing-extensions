const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createContext, runInContext } = require('node:vm');
const test = require('node:test');

function load(file, overrides = {}) {
  const box = createContext({ URL, AbortController, ...overrides });
  runInContext(readFileSync(join(__dirname, '..', file), 'utf8'), box, { filename: file });
  return box;
}

test('旧设置兼容，区分未安装、关闭和坏值', () => {
  const { normalize, isSetting, pageKind } = load('shared/settings.js').FlashSettings;
  assert.equal(normalize(undefined).enabled, true);
  assert.equal(normalize(null).enabled, false);
  const old = normalize({ enabled: false, autoConfirm: false, mouseInterval: 10, unrelated: true });
  assert.equal(old.enabled, false);
  assert.equal(old.autoConfirm, false);
  assert.equal(old.mouseInterval, 10);
  assert.equal(old.mouseSim, true);
  assert.equal(old.unrelated, undefined);
  assert.equal(normalize({ autoResume: 'false', mouseInterval: Infinity }).autoResume, false);
  assert.equal(normalize({ mouseInterval: '6' }).mouseInterval, 4);
  assert.equal(isSetting('__proto__', {}), false);
  assert.equal(isSetting('enabled', 1), false);
  assert.equal(pageKind('https://mooc1.chaoxing.com/ananas/modules/video/index.html'), 'player');
  assert.equal(pageKind('https://mooc2-ans.chaoxing.com/mooc-ans/mycourse/studentstudy'), 'course');
  for (const url of [
    'about:blank', 'https://i.mooc.chaoxing.com/space/index',
    'https://mooc1.chaoxing.com/exam/test',
    'https://mooc1.chaoxing.com/ananas/modules/video/index.html?exam=1',
    'https://mooc1.chaoxing.com.evil.invalid/ananas/modules/video/index.html'
  ]) assert.equal(pageKind(url), '');
});

test('晚到的初始化读取无法覆盖较新的设置，读失败不启用', async () => {
  const snapshots = [];
  let changed;
  let read;
  let reject;
  const chrome = {
    storage: {
      local: { get: () => new Promise((resolve, fail) => { read = resolve; reject = fail; }) },
      onChanged: { addListener(fn) { changed = fn; }, removeListener() {} }
    }
  };
  const { KEY, watch } = load('shared/settings.js', { chrome }).FlashSettings;
  const store = watch((snapshot, message) => snapshots.push([snapshot, message]));
  changed({ [KEY]: { newValue: { enabled: false, autoConfirm: false } } }, 'local');
  read({ [KEY]: { enabled: true } });
  await new Promise(setImmediate);
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0][0].autoConfirm, false);
  const second = store.refresh();
  reject(new Error('fixture'));
  await second;
  assert.equal(snapshots[1][0], null);
  assert.equal(snapshots[1][1], '读取设置失败');
});

test('后台串行合并两个入口的修改，写失败后仍可保存，重启由存储恢复', async () => {
  let stored = { enabled: false, autoConfirm: true, mouseSim: true };
  let callback;
  let failing = false;
  const chrome = {
    runtime: { id: 'flash', getURL: name => 'chrome-extension://flash/' + name,
      onMessage: { addListener(fn) { callback = fn; } } },
    storage: { local: {
      async get() { return { cx_flash_settings: { ...stored } }; },
      async set(data) {
        if (failing) throw Error('storage failure');
        stored = { ...data.cx_flash_settings };
      }
    } },
    tabs: { async sendMessage() {} }
  };
  const box = load('shared/settings.js', { chrome, importScripts() {} });
  const boot = () => runInContext(readFileSync(join(__dirname, '../worker.js'), 'utf8'), createContext({
    FlashSettings: box.FlashSettings, chrome, importScripts() {}
  }));
  const send = (key, value, sender) => new Promise(resolve => {
    const asyncReply = callback({ type: 'flash:set', key, value }, sender, resolve);
    if (!asyncReply) resolve(null);
  });
  const popup = { id: 'flash', url: chrome.runtime.getURL('popup.html') };
  const panel = { id: 'flash', url: 'https://mooc1.chaoxing.com/mycourse/studentstudy', frameId: 0,
    documentId: 'document', tab: { id: 1 }, documentLifecycle: 'active' };
  boot();
  await Promise.all([send('autoConfirm', false, panel), send('mouseSim', false, popup)]);
  assert.equal(stored.autoConfirm, false);
  assert.equal(stored.mouseSim, false);
  assert.equal(stored.enabled, false);
  assert.equal(await send('enabled', true, { ...panel, frameId: 1 }), null);
  failing = true;
  assert.equal((await send('enabled', true, popup)).ok, false);
  assert.equal(stored.enabled, false);
  failing = false;
  assert.equal((await send('enabled', true, popup)).ok, true);
  boot();
  await send('mouseInterval', 6, popup);
  assert.equal(stored.enabled, true);
  assert.equal(stored.autoConfirm, false);
  assert.equal(stored.mouseInterval, 6);
});

function fakeTarget() {
  const callbacks = new Map();
  return {
    addEventListener(type, callback) {
      if (!callbacks.has(type)) callbacks.set(type, []);
      callbacks.get(type).push(callback);
    },
    fire(type, data) {
      for (const callback of callbacks.get(type) || []) callback({ isTrusted: true, ...data });
    }
  };
}

function fakePlayer() {
  const fakeTimers = new Map();
  const reports = [];
  let id = 0;
  let now = 5000;
  let attempts = 0;
  const window = fakeTarget();
  const video = {
    ...fakeTarget(),
    paused: true, ended: false, seeking: false, currentSrc: 'first',
    action() { return Promise.reject(new Error('rejected')); },
    play() { attempts++; return this.action(); }
  };
  const box = load('features.js', {
    window, Element: class {}, performance: { now: () => now },
    setTimeout(callback) { fakeTimers.set(++id, callback); return id; },
    clearTimeout(token) { fakeTimers.delete(token); }
  });
  const lifetime = new AbortController();
  const controller = box.FlashFeatures.createVideoState(video, lifetime.signal, (...event) => reports.push(event), () => true);
  const started = () => { video.paused = false; video.fire('playing'); };
  const paused = () => { video.paused = true; video.fire('pause'); };
  return { video, window, reports, controller, lifetime, started, paused, fakeTimers,
    attempts: () => attempts, advance: time => { now += time; } };
}

test('首次未播放、用户暂停、换源均不会被当成可恢复的暂停', () => {
  const p = fakePlayer();
  assert.equal(p.controller.canUsePrompt(), false);
  p.started();
  p.window.fire('keydown');
  p.paused();
  assert.equal(p.controller.canUsePrompt(), false);
  p.advance(2000);
  p.started();
  p.paused();
  assert.equal(p.controller.canUsePrompt(), true);
  p.video.currentSrc = 'second';
  p.controller.attempt();
  assert.equal(p.attempts(), 0);
});

test('被拒绝的播放不增加成功计数，且只尝试一次', async () => {
  const p = fakePlayer();
  p.started();
  p.paused();
  p.controller.attempt();
  p.controller.attempt();
  await new Promise(setImmediate);
  assert.equal(p.attempts(), 1);
  assert.deepEqual(p.reports, [['', 'failed']]);
  p.controller.attempt();
  assert.equal(p.attempts(), 1);
});

test('只计真实成功，拒绝已过期、已关停和已换源的结果', async () => {
  for (const kind of ['resolve', 'stop', 'timeout', 'new-source']) {
    const p = fakePlayer();
    let complete;
    p.video.action = () => new Promise(resolve => { complete = resolve; });
    p.started();
    p.paused();
    p.controller.attempt();
    if (kind === 'stop') p.lifetime.abort();
    if (kind === 'timeout') [...p.fakeTimers.values()][0]();
    if (kind === 'new-source') p.video.currentSrc = 'second';
    p.video.paused = false;
    complete();
    await new Promise(setImmediate);
    assert.equal(p.reports.filter(event => event[0] === 'resumed').length, kind === 'resolve' ? 1 : 0);
    assert.equal(p.fakeTimers.size, 0);
  }
});

test('双帧独立、重放不增加、子帧换文档保留旧贡献并拒绝迟到消息', () => {
  const stats = load('shared/settings.js').FlashSettings.createStats();
  function add(frameId, documentId, birth, seq, mouseMoves) {
    return stats.add({ frameId, documentId, birth, seq, counts: { mouseMoves, resumed: 0, confirmed: 0 } });
  }
  add(1, 'a', 1, 1, 10);
  add(2, 'b', 2, 1, 3);
  add(1, 'a', 1, 2, 11);
  add(2, 'b', 2, 2, 4);
  assert.equal(stats.totals().mouseMoves, 15);
  assert.equal(add(1, 'a', 1, 2, 11), false);
  add(1, 'c', 3, 1, 1);
  assert.equal(add(1, 'a', 1, 3, 99), false);
  assert.equal(stats.totals().mouseMoves, 16);
});
