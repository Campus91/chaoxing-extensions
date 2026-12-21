'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const F = require('../features.js');

function frame(changes = {}) {
  return { children: 0, media: [], tasks: { done: 0, total: 0 }, quiz: 'unknown', ...changes };
}

test('chapter tracks sibling frames, deduplicates sequence numbers, and drops stale documents', () => {
  const chapter = F.createChapterState('chapter-10');
  const snapshot = (changes = {}) => frame({ token: 'chapter-10', birth: 10, seq: 1, ...changes });
  assert.equal(chapter.add(0, 'top', snapshot({ children: 2 })), true);
  assert.equal(chapter.add(1, 'left', snapshot({ media: [{ progress: 90 }] })), true);
  assert.equal(chapter.add(2, 'right', snapshot({ media: [{ progress: 50 }] })), true);
  assert.equal(chapter.add(1, 'left', snapshot({ media: [{ progress: 99 }] })), false);
  assert.equal(chapter.add(1, 'left-new', snapshot({ birth: 12, media: [{ progress: 25 }] })), true);
  assert.equal(chapter.add(1, 'left', snapshot({ seq: 9 })), false);
  assert.equal(chapter.add(2, 'right', snapshot({ token: 'previous', seq: 2 })), false);
  assert.deepEqual(F.assessment(chapter.frames, 'off').media.map(video => video.progress), [25, 50]);
});

test('90 percent only shows local progress, and multiple videos must satisfy the configured timing', () => {
  const items = new Map([
    [0, frame({ children: 2, quiz: 'absent', tasks: { total: 2, done: 0 } })],
    [1, frame({ media: [{ progress: 90, ended: false }] })],
    [2, frame({ media: [{ progress: 100, ended: true }] })]
  ]);
  assert.equal(F.assessment(items, 'taskdone').canSwitch, false);
  assert.equal(F.assessment(items, 'ended').canSwitch, false);
  items.get(0).tasks.done = 2;
  assert.equal(F.assessment(items, 'taskdone').canSwitch, true);
  assert.equal(F.assessment(items, 'ended').canSwitch, false);
  items.get(1).media[0].ended = true;
  assert.equal(F.assessment(items, 'ended').canSwitch, true);
  items.delete(2);
  assert.equal(F.assessment(items, 'ended').canSwitch, false);
});

test('quiz inventory blocks navigation through pending, missing, and timed-out evidence', () => {
  const items = new Map([
    [0, frame({ children: 1, quiz: 'present', tasks: { done: 1, total: 1 } })],
    [1, frame({ quiz: 'present', media: [{ progress: 100, ended: true }] })]
  ]);
  assert.equal(F.assessment(items, 'taskdone').canSwitch, false);
  items.get(1).quizState = { scope: 'chapter', state: 'manual' };
  assert.equal(F.assessment(items, 'ended').canSwitch, false);
  items.get(1).quizState.state = 'confirming';
  assert.equal(F.assessment(items, 'ended').canSwitch, false);
  items.get(1).quizState.state = 'submitted';
  assert.equal(F.assessment(items, 'ended').canSwitch, true);
});

test('submit claim can be spent once per quiz and belongs to the current chapter', () => {
  const chapter = F.createChapterState('chapter-10');
  assert.equal(chapter.claim('chapter'), true);
  assert.equal(chapter.claim('chapter'), false);
  assert.equal(chapter.claim('popup-1'), true);
  assert.equal(chapter.claim('popup-1'), false);
  assert.equal(F.createChapterState('chapter-11').claim('chapter'), true);
});

test('answer parser rejects reasoning fragments, partial or invalid choices, and unknown judge labels', () => {
  const options = [{ id: 'A', text: '对' }, { id: 'B', text: '错' }, { id: 'C', text: '其他' }];
  assert.deepEqual(F.parseAnswer('BC', 'multi', options), ['B', 'C']);
  assert.deepEqual(F.parseAnswer('错', 'judge', options), ['B']);
  for (const text of ['b', '答案是 B', 'B，因为...', 'AD', 'BB', 'A C', '']) {
    assert.equal(F.parseAnswer(text, 'multi', options), null);
  }
  assert.equal(F.parseAnswer('AB', 'single', options), null);
  assert.equal(F.parseAnswer('不正确', 'judge', options), null);
});

test('direct mode preserves explicit choice fallback and allows chapter submission', () => {
  const options = [{ id: 'A', text: '对', selected: true },
    { id: 'B', text: '错', selected: false }, { id: 'C', text: '其他', selected: false }];
  assert.deepEqual(F.fallbackAnswer('multi', options), ['B', 'C']);
  assert.deepEqual(F.fallbackAnswer('judge', options), ['A']);
  assert.equal(F.maySubmit('chapter', 'cautious', false), false);
  assert.equal(F.maySubmit('chapter', 'cautious', true), true);
  assert.equal(F.maySubmit('chapter', 'direct', false), true);
  assert.equal(F.maySubmit('popup', 'cautious', false), true);
  assert.equal(F.maySubmit('exam', 'direct', true), false);
});