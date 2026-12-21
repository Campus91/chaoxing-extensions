'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  KEYS, supportedSpace, accountKey, scopedKey, parseDeadline, deadlineFromList, fresh,
  exactCompatible, oldPreference, requestScope,
} = require('../revamp.js');

const ms = (text) => Date.parse(text);

test('space routing and account storage only identify supported inputs', () => {
  assert.equal(supportedSpace(new URL('https://i.chaoxing.com/base?ws=1')), true);
  assert.equal(supportedSpace(new URL('https://i3.mooc.chaoxing.com/space/')), true);
  for (const address of [
    'https://i.chaoxing.com/base-test',
    'https://i.chaoxing.com/exam',
    'https://i.chaoxing.com.example.test/base',
    'https://passport2.chaoxing.com/base',
  ]) assert.equal(supportedSpace(new URL(address)), false);
  const first = accountKey('i.chaoxing.com', '123456');
  const second = accountKey('i.chaoxing.com', '654321');
  assert.equal(accountKey('i.chaoxing.com', '张同学'), '');
  assert.equal(scopedKey(KEYS.works, ''), '');
  assert.equal(scopedKey(KEYS.works, first), 'cxr.cache.works.v1.i.chaoxing.com%7C123456');
  assert.notEqual(scopedKey(KEYS.works, first), scopedKey(KEYS.works, second));
  assert.notEqual(scopedKey(KEYS.works, first), scopedKey(KEYS.messages, first));
});

test('only course and view preferences are eligible for legacy migration', () => {
  assert.deepEqual(oldPreference(KEYS.order, ['123_456', '123_456', 'bad', null, 4]), ['123_456']);
  assert.deepEqual(oldPreference(KEYS.chapters, []), []);
  assert.deepEqual(oldPreference(KEYS.ui, {
    tab: 'chapter', sortMode: 'deadline-desc', onlyPending: true, courseFilter: '123_456',
  }), { tab: 'chapter', sortMode: 'deadline-desc', onlyPending: true, courseFilter: '123_456' });
  assert.deepEqual(oldPreference(KEYS.ui, { tab: '__proto__', sortMode: 'constructor', onlyPending: 1 }), {
    tab: 'work', sortMode: 'deadline-asc', onlyPending: false, courseFilter: '',
  });
  assert.equal(oldPreference(KEYS.works, ['123_456']), null);
});

test('site date follows Asia/Shanghai, including cross-year and expired details', () => {
  const now = ms('2026-12-30T12:00:00+08:00');
  const january = ms('2027-01-05T08:00:00+08:00');
  assert.deepEqual(parseDeadline('截止时间：01-05 08:00', { now, estimate: january - 44_000 }), { kind: 'time', at: january });
  const recent = ms('2026-12-27T08:00:00+08:00');
  assert.deepEqual(parseDeadline('截止时间：12-27 08:00', { now, expired: true }), { kind: 'time', at: recent });
  assert.deepEqual(parseDeadline('截止时间：2030年09月24日 09:15:30', { now }), {
    kind: 'time', at: ms('2030-09-24T09:15:30+08:00'),
  });
  assert.deepEqual(parseDeadline('截止时间：2026-02-30 10:00', { now }), { kind: 'unknown' });
});

test('relative text becomes an absolute, stable deadline and separates absent states', () => {
  const now = ms('2027-01-01T12:00:00+08:00');
  assert.deepEqual(deadlineFromList('剩余2天3小时10分钟', now, false), {
    kind: 'time', at: now + (2 * 1440 + 3 * 60 + 10) * 60_000, approximate: true,
  });
  assert.deepEqual(deadlineFromList('截止时间：不限', now, false), { kind: 'none' });
  assert.deepEqual(deadlineFromList('已截止', now, false), { kind: 'expired' });
  assert.deepEqual(deadlineFromList('不可识别的格式', now, false), { kind: 'unknown' });
});

test('expired, future and extended deadline cache entries are rejected correctly', () => {
  const now = 1_800_000_000_000;
  const exact = { ts: now - 10_000, value: { kind: 'time', at: now + 200_000 } };
  const approximate = { kind: 'time', approximate: true, at: now + 160_000 };
  assert.equal(exactCompatible(approximate, exact, now), true);
  assert.equal(exactCompatible({ ...approximate, at: now + 900_000 }, exact, now), false);
  assert.equal(exactCompatible(approximate, { ...exact, ts: now - 600_000 }, now), false);
  assert.equal(fresh({ ts: now + 1 }, 90_000, now), false);
  assert.equal(fresh({ ts: now - 90_000 }, 90_000, now), false);
  assert.equal(fresh({ ts: now - 89_999 }, 90_000, now), true);
});

test('navigation and account changes invalidate late async replies', async () => {
  const session = new AbortController();
  const page = new AbortController();
  const scope = requestScope(session, page.signal);
  let settle;
  const pending = scope.run(() => new Promise((resolve) => { settle = resolve; }));
  page.abort();
  settle('old file list');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(scope.valid(), false);
  const next = requestScope(session, new AbortController().signal);
  assert.equal(await next.run(() => 'current file list'), 'current file list');
  session.abort();
  await assert.rejects(next.run(() => 'old account'), { name: 'AbortError' });
});
