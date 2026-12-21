(() => {
  'use strict';

  const VISIBLE = '[hidden], [inert], [aria-hidden="true"]';
  const TABS = '.chapter-tabs, .tabs, .tablinks, .tabList, [role="tablist"], .prev_ul';
  const QUIZ = '.TiMu, [data-quiz-result], .quiz-result, .work-result, #workpop';
  const PROMPTS = 'dialog[open], [role="dialog"], [role="alertdialog"], .layui-layer-dialog, .vjs-modal-dialog';
  const TASKS = '.ans-attach-ct, .ans-job-icon, [data-task-status]';
  const NEXT = '#nextBtn, .next-btn, .nextbutton, .nextChapter, .position-nav .next, [title="下一节"]';

  function visible(node) {
    if (!node?.isConnected || node.closest(VISIBLE) || !node.getClientRects().length) return false;
    const style = node.ownerDocument.defaultView.getComputedStyle(node);
    return style.visibility === 'visible' && style.opacity !== '0';
  }

  function enabled(node) {
    return visible(node) && !node.matches(':disabled, [aria-disabled="true"], .disabled');
  }

  function label(node) {
    return String(node?.value || node?.innerText || node?.textContent || '').trim().replace(/\s+/g, ' ');
  }

  function scope(win, classifier) {
    const kind = classifier(win.location.href);
    if (!kind || (win === win.top && kind !== 'course') || (win !== win.top && kind === 'course')) return '';
    return kind;
  }

  function chapterKey(doc) {
    const active = doc.querySelector('#coursetree [aria-current="page"], #coursetree .currents, #coursetree .active, .chapter-tree [aria-current="page"], .chapter-tree .active, [data-chapter-id][aria-current="true"]');
    const activeId = active?.dataset.chapterId || active?.querySelector('[data-chapter-id]')?.dataset.chapterId || active?.id;
    return doc.location.pathname + doc.location.search + doc.location.hash + '|' + (activeId || active?.getAttribute('href') || '');
  }

  function frameKey(doc) {
    return doc.location.pathname + doc.location.search + doc.location.hash;
  }

  function findNext(doc) {
    const candidates = [...doc.querySelectorAll(NEXT)]
      .filter(node => enabled(node) && !node.closest(PROMPTS));
    return candidates.length === 1 ? candidates[0] : null;
  }

  function quizTab(doc) {
    const candidates = [...doc.querySelectorAll(TABS)].flatMap(root =>
      [...root.querySelectorAll('a, button, [role="tab"], [onclick]')].filter(enabled));
    return [...new Set(candidates)].find(node => /^(章节测验|章节检测|章节测试)$/.test(label(node))) || null;
  }

  function quizInventory(doc, kind) {
    if (kind === 'quiz' || [...doc.querySelectorAll(QUIZ)].some(visible) || quizTab(doc)) return 'present';
    if (kind !== 'course' && kind !== 'cards') return 'unknown';
    if ([...doc.querySelectorAll(TABS)].some(root => visible(root) &&
        [...root.querySelectorAll('a, button, [role="tab"], [onclick]')].some(node => visible(node) && /^(视频|章节视频|课程视频|学习视频|图文|课程内容)$/.test(label(node))))) return 'absent';
    return 'unknown';
  }

  function taskEvidence(doc) {
    const tasks = [...doc.querySelectorAll(TASKS)].filter(node => visible(node) &&
      (node.matches('.ans-job-icon, [data-task-status]') || !node.querySelector('.ans-job-icon, [data-task-status]')));
    return {
      done: tasks.filter(node => {
        const marker = node.closest('.ans-job-finished, .ans-job-icon-finished, [data-task-status="completed"]');
        return !!marker || /^(任务点已完成|已完成任务点)$/.test(node.getAttribute('title') || label(node));
      }).length,
      total: tasks.length
    };
  }

  function playbackDialog(doc) {
    const dialogs = [...doc.querySelectorAll(PROMPTS)].filter(visible);
    if (dialogs.length !== 1) return null;
    const dialog = dialogs[0];
    const buttons = [...dialog.querySelectorAll('button, a[href], input, [role="button"]')].filter(enabled);
    const [button] = buttons;
    if (buttons.length !== 1 || button.tagName !== 'BUTTON' || button.form ||
        dialog.querySelector('form') || label(button) !== '继续播放') return null;
    const text = label(dialog).replace(/[\s。！，：]/g, '');
    return /^(?:播放提示)?(?:视频)?播放已暂停请点击继续播放继续播放$/.test(text) ? button : null;
  }

  function requestId() {
    return globalThis.crypto.randomUUID?.() || globalThis.crypto.getRandomValues(new Uint32Array(4)).join('-');
  }

  function createChapterState(token) {
    const frames = new Map();
    const birth = new Map();
    const claims = new Set();
    const state = { token, frames, phase: 'playing', cancelled: false, switched: false };
    state.claim = key => {
      if (claims.has(key)) return false;
      claims.add(key);
      return true;
    };
    state.add = (frameId, documentId, event) => {
      if (event.token !== token || !Number.isFinite(event.birth) || !Number.isInteger(event.seq)) return false;
      const old = frames.get(frameId);
      const previousBirth = birth.get(frameId);
      if (old?.documentId === documentId && old.seq >= event.seq) return false;
      if (old?.documentId !== documentId && previousBirth !== undefined && previousBirth >= event.birth) return false;
      birth.set(frameId, event.birth);
      if (event.gone) frames.delete(frameId);
      else frames.set(frameId, { ...event, documentId });
      return true;
    };
    return state;
  }

  function assessment(frames, mode) {
    const rows = [...frames.values()];
    const media = rows.flatMap(frame => frame.media);
    const expected = rows.reduce((sum, frame) => sum + frame.children, 0);
    const joined = rows.length > 0 && expected === rows.length - 1;
    const complete = rows.reduce((sum, frame) => sum + frame.tasks.done, 0);
    const tasks = rows.reduce((sum, frame) => sum + frame.tasks.total, 0);
    const platformDone = tasks > 0 && complete === tasks;
    const allEnded = media.length > 0 && media.every(item => item.ended);
    const allStarted = media.length > 0 && media.every(item => item.progress > 0 || item.ended);
    const hasQuiz = rows.some(row => row.quiz === 'present');
    const absentQuiz = rows.some(row => row.quiz === 'absent');
    const quizDone = rows.some(row => row.quizState?.scope === 'chapter' && row.quizState.state === 'submitted');
    const pendingQuiz = rows.some(row => row.quizState && row.quizState.state !== 'submitted');
    const chapterQuizLoading = rows.some(row => row.quiz === 'present' && row.quizState?.scope !== 'popup');
    const mediaReady = mode === 'ended' ? allEnded && (!tasks || platformDone) :
      platformDone && (!media.length || allStarted) && (complete >= media.length || allEnded);
    return {
      joined, media, tasks, complete, allEnded, hasQuiz, quizDone, pendingQuiz, chapterQuizLoading,
      canSwitch: joined && mediaReady && !pendingQuiz && (quizDone || (!hasQuiz && absentQuiz)),
      canOpenQuiz: joined && (platformDone || allEnded ||
        (!media.length && tasks === 0 && rows.some(row => row.quiz === 'present' && row.children === 0)))
    };
  }

  function parseAnswer(text, type, options) {
    const answer = String(text || '').trim();
    if (type === 'judge' && /^(对|错|正确|错误|true|false|√|×)$/i.test(answer)) {
      const want = /^(对|正确|true|√)$/i.test(answer);
      const matches = options.filter(item => want ?
        /^(对|正确|true|√)$/i.test(item.text) : /^(错|错误|false|×)$/i.test(item.text));
      return matches.length === 1 ? [matches[0].id] : null;
    }
    if (!/^[A-H]+$/.test(answer)) return null;
    const letters = Array.from(answer);
    if ((type !== 'multi' && letters.length !== 1) || new Set(letters).size !== letters.length ||
        letters.some(letter => !options.some(item => item.id === letter))) return null;
    return letters;
  }

  function fallbackAnswer(type, options) {
    if (type === 'judge') return parseAnswer('对', type, options) || [options[0].id];
    const unselected = options.filter(option => !option.selected);
    const count = type === 'multi' ? 2 : 1;
    const pool = unselected.length >= count ? unselected : options;
    return pool.slice(0, count).map(option => option.id);
  }

  function maySubmit(scope, mode, chapterPreference) {
    return scope === 'popup' || (scope === 'chapter' && (mode === 'direct' || chapterPreference));
  }

  const api = { PROMPTS, visible, enabled, label, scope, chapterKey, frameKey, findNext, quizTab, requestId,
    quizInventory, taskEvidence, playbackDialog, createChapterState, assessment, parseAnswer, fallbackAnswer, maySubmit };
  globalThis.SuiteCourseFeatures = Object.freeze(api);
  if (typeof module === 'object') module.exports = api;
})();