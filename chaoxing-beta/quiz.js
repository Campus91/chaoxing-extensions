(() => {
  'use strict';
  const A = globalThis.SuiteCourse;
  const F = globalThis.SuiteCourseFeatures;
  if (!A || !F) return;

  const QUESTION = '.TiMu';
  const HEAD = '.Zy_TItle, .questionTitle, .question-title, .title, [data-question-type]';
  const CHOICE = 'span.num_option[data], span.num_option_dx[data], [role="radio"][data], [role="checkbox"][data], input[type="radio"], input[type="checkbox"]';
  const ACTION = 'button, a[href], input[type="submit"], input[type="button"], [role="button"]';
  const RESULT = '.quiz-result, .work-result, .result, .mark_score, .score, [data-quiz-result], [role="status"], [role="alert"]';
  const SUCCESS = /^(?:测验|答题|作答|试卷|任务点)?(?:已提交|提交成功|已完成提交|交卷成功)(?:[。！!，, ]|$)/;
  const CONFIRM = /^(?:(?:提示|测验|章节测验|提交确认)\s*)?(?:确认提交|确定提交|是否提交|确认交卷|交卷确认)(?:(?:本次)?(?:测验|答案|作答))?[？?。！!]*$/;
  const SUBMIT = /^(提交|提交答案|提交测验|交卷)$/;
  const GARBLED = /[扢紥截戦扵扴扲扡戫抵扻扸戱扥釦扈扊扅扃扆戯戰戱戲戬戭戮搴灏忕抂祏縆貗賏赬逽鎍闂雬靏頖餫騳鰋鲄齥捊挸掽畍畂祊祔祾竐竧笿籶糽絙絺綀綐縬艬芔莻蕔襎覔詾譺遟郺鎍镼霔餼駳鯦鵮龒]/g;
  const CHAPTER = /^\/(?:mooc-ans\/)?work\/(?:doHomeWorkNew|doHomeWork|selectWorkQuestion)\/?$/i;

  const requests = new Map();
  const attempts = new Set();
  const questionStates = new WeakMap();
  let current = null;
  let observer;
  let queued = false;
  let nextId = 0;
  let inView = A.topFrame;
  let frameVisibility;

  function config() {
    const s = A.settings();
    return s && JSON.stringify([s.modQuiz, s.autoQuiz, s.quizFill, s.autoQuizSubmit,
      s.quizMode, s.aiEnabled, s.aiConfigured, s.aiProvider, s.aiModel, s.aiWebDoubao]);
  }

  function eligible() {
    const s = A.settings();
    return A.isActive() && s?.modQuiz && (s.autoQuiz || s.quizFill) && !document.hidden && inView;
  }

  function quizRoot() {
    if (A.kind === 'quiz') {
      if (!document.body) return null;
      return { root: document.body, scope: CHAPTER.test(location.pathname) ? 'chapter' : 'popup' };
    }
    const dialogs = [...document.querySelectorAll(F.PROMPTS)]
      .filter(dialog => F.visible(dialog) && [...dialog.querySelectorAll(QUESTION)].some(F.visible));
    if (dialogs.length === 1) return { root: dialogs[0], scope: 'popup' };
    return null;
  }

  function currentQuestions(root) {
    return [...root.querySelectorAll(QUESTION)].filter(F.visible);
  }

  function knownSelected(node, option) {
    if (option) return option.checked;
    const parent = node.closest('label, li, [role="radio"], [role="checkbox"], .option, .answerOption');
    const selector = '[aria-checked="true"], [aria-selected="true"], .checked, .selected, .current, .active, .check_answer, .check_answer_dx, .num_option_on, .num_option_dx_on';
    return node.matches(selector) || !!parent?.matches(selector);
  }

  function metadata(item) {
    const heading = item.querySelector(HEAD);
    const headingText = F.label(heading);
    const typeAttr = heading?.getAttribute('data-question-type') || item.getAttribute('data-question-type') || '';
    const options = [];
    const seen = new Set();
    const nodes = [...item.querySelectorAll(CHOICE)].filter(node => {
      if (F.visible(node)) return true;
      return node.matches('input') && (F.visible(node.closest('label')) || [...node.labels].some(F.visible));
    });
    for (const node of nodes) {
      const input = node.matches('input') ? node : node.querySelector('input[type="radio"], input[type="checkbox"]') ||
        node.closest('label')?.querySelector('input[type="radio"], input[type="checkbox"]') || null;
      const parent = node.closest('[data], label, li');
      const id = node.getAttribute('data') || parent?.getAttribute('data') || input?.value;
      if (!/^[A-H]$/.test(id || '') || seen.has(id) || (!input && !F.enabled(node)) || input?.disabled) continue;
      const wrapper = node.closest('label, li, .option, .answerOption, .answer_p') || input?.labels?.[0] || node;
      const click = input && !F.visible(input) ? (input.labels?.[0] || wrapper) : (input || node);
      if (!F.enabled(click)) continue;
      seen.add(id);
      options.push({ id, node, click, text: F.label(wrapper).replace(/^[A-H][.、：: ]+\s*/, ''),
        input, selected: knownSelected(node, input) });
    }
    let type = '';
    if (/填空|简答|问答|论述|作文|匹配|排序|计算/.test(headingText)) return { options, type };
    if (/判断/.test(headingText) || typeAttr === 'judge') type = 'judge';
    else if (/多选|多项/.test(headingText) || typeAttr === 'multi' ||
        options.some(option => option.input?.type === 'checkbox' || option.node.matches('.num_option_dx, [role="checkbox"]'))) type = 'multi';
    else if (/单选/.test(headingText) || typeAttr === 'single' ||
        options.every(option => option.input?.type === 'radio' || option.node.matches('[role="radio"]'))) type = 'single';
    if (options.length < 2 || nodes.some(node => !options.some(option => node === option.node || node === option.input))) type = '';
    return { options, type };
  }

  function signature(item) {
    const meta = metadata(item);
    const heading = item.querySelector(HEAD);
    return JSON.stringify([F.label(heading || item), meta.type, meta.options.map(option => [option.id, option.text])]);
  }

  function sameQuestions(run) {
    const visibleQuestions = currentQuestions(run.root);
    return visibleQuestions.length === run.items.length && run.items.every((item, index) =>
      item === visibleQuestions[index] && signature(item) === run.signatures[index]);
  }

  function alive(run, allowUIChange = false) {
    return run === current && !run.abort.signal.aborted && eligible() && run.token === A.token() &&
      run.route === A.route() && run.config === config() && run.root.isConnected &&
      (allowUIChange || sameQuestions(run));
  }

  function delay(ms, signal) {
    return new Promise(resolve => {
      if (signal.aborted) return resolve(false);
      const abort = () => { clearTimeout(timer); resolve(false); };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve(true);
      }, ms);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  function setState(run, state, reason) {
    if (run !== current) return;
    run.state = state;
    A.updateQuiz({ state, scope: run.scope, ...(reason ? { reason } : {}) });
  }

  function succeeded(root) {
    if ([...root.querySelectorAll(RESULT)].some(node => F.visible(node) && !node.closest(QUESTION) &&
        (SUCCESS.test(F.label(node)) || (node.matches('.quiz-result, .work-result, .mark_score, [data-quiz-result]') &&
        /我的答案|作答记录|测验得分/.test(F.label(node)))))) return true;
    return [...root.querySelectorAll('[data-submit-state="submitted"], [data-quiz-result="submitted"]')].some(node =>
      F.visible(node) && !node.closest(QUESTION));
  }

  function screenshotRect(item) {
    let rect = item.getBoundingClientRect();
    let x = rect.left;
    let y = rect.top;
    let w = window;
    try {
      while (w !== w.top) {
        const frame = w.frameElement;
        if (!frame || x < 0 || y < 0 || x + rect.width > w.innerWidth || y + rect.height > w.innerHeight) return null;
        const parent = frame.getBoundingClientRect();
        const scaleX = parent.width / frame.offsetWidth;
        const scaleY = parent.height / frame.offsetHeight;
        if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY)) return null;
        x = parent.left + (x + frame.clientLeft) * scaleX;
        y = parent.top + (y + frame.clientTop) * scaleY;
        rect = { width: rect.width * scaleX, height: rect.height * scaleY };
        w = w.parent;
      }
      return { x, y, w: rect.width, h: rect.height, viewportWidth: w.innerWidth, viewportHeight: w.innerHeight };
    } catch {
      return null;
    }
  }

  async function answer(run, item, meta) {
    const s = A.settings();
    const useAPI = s.aiEnabled && s.aiConfigured;
    const useDoubao = s.aiWebDoubao;
    if (!useAPI && !useDoubao) return null;
    const heading = F.label(item.querySelector(HEAD));
    const text = F.label(item);
    const unclear = !heading || (text.match(GARBLED) || []).length > 1 || [...item.querySelectorAll('img')].some(F.visible);
    let question = text;
    let imageDataUrl = '';
    if (unclear) {
      const rect = screenshotRect(item);
      if (rect && useAPI) {
        const resp = await A.send({ type: 'ocr', rect });
        if (!alive(run)) return null;
        question = resp?.ok && typeof resp.text === 'string' && resp.text.trim() ? resp.text : '';
      } else {
        question = '';
      }
      if (!question && rect && useDoubao) {
        const resp = await A.send({ type: 'shot', rect });
        if (!alive(run)) return null;
        imageDataUrl = resp?.ok && typeof resp.dataUrl === 'string' ? resp.dataUrl : '';
      }
      if (!question && !imageDataUrl) return null;
    }
    const format = meta.type === 'judge' ? '只输出 对 或 错' :
      (meta.type === 'multi' ? '只输出所有答案的大写选项字母，连写不加空格' : '只输出一个大写选项字母');
    const prompt = '请回答下方课程练习。' + format + '。有疑问时只回复“不确定”。\n' +
      (question || '题目见图片').slice(0, 1800);
    if (useAPI && question) {
      const reply = await A.send({ type: 'ai', prompt });
      if (!alive(run)) return null;
      const letters = reply?.ok && !reply.reasoning && F.parseAnswer(reply.text, meta.type, meta.options);
      if (letters) return letters;
    }
    if (useDoubao && (question || imageDataUrl)) {
      const reply = await A.send({ type: 'ai-web', question: prompt, imageDataUrl });
      if (!alive(run)) return null;
      return reply?.ok ? F.parseAnswer(reply.text, meta.type, meta.options) : null;
    }
    return null;
  }

  function matching(item, wanted) {
    const selected = metadata(item).options.filter(option => option.selected).map(option => option.id);
    return selected.length === wanted.length && selected.every(id => wanted.includes(id));
  }

  async function fill(run, item, wanted) {
    const meta = metadata(item);
    if (matching(item, wanted)) return true;
    if (meta.options.some(option => option.selected && !wanted.includes(option.id))) return false;
    for (const option of meta.options) {
      if (!alive(run) || otherDialogs(run).length) return false;
      const fresh = metadata(item).options.find(candidate => candidate.id === option.id);
      if (!fresh) return false;
      const picked = wanted.includes(option.id);
      if (fresh.selected === picked || (!picked && meta.type !== 'multi')) continue;
      if (!F.enabled(fresh.click)) return false;
      fresh.click.click();
      if (!await delay(100, run.abort.signal) || !alive(run) ||
          !metadata(item).options.some(candidate => candidate.id === option.id && candidate.selected === picked)) return false;
    }
    return matching(item, wanted);
  }

  function uniqueButton(root, expression) {
    const controls = [...root.querySelectorAll(ACTION)].filter(node =>
      F.enabled(node) && expression.test(F.label(node)));
    return controls.length === 1 ? controls[0] : null;
  }

  function otherDialogs(run) {
    return [...document.querySelectorAll('#workpop, ' + F.PROMPTS)]
      .filter(dialog => dialog !== run.root && F.visible(dialog));
  }

  function confirmation(run) {
    const dialogs = otherDialogs(run);
    if (dialogs.length !== 1 || dialogs[0].querySelector(QUESTION)) return null;
    const prompt = dialogs[0].cloneNode(true);
    prompt.querySelectorAll(ACTION + ', [aria-hidden="true"]').forEach(node => node.remove());
    if (!CONFIRM.test(F.label(prompt))) return null;
    const buttons = [...dialogs[0].querySelectorAll(ACTION)].filter(F.enabled);
    if (buttons.some(button => !/^(取消|关闭|返回|×|提交|确定|确认提交|交卷|继续提交)$/.test(F.label(button)))) return null;
    return uniqueButton(dialogs[0], /^(提交|确定|确认提交|交卷|继续提交)$/);
  }

  function claim(run) {
    return new Promise(resolve => {
      const request = F.requestId();
      const remove = () => { clearTimeout(timer); requests.delete(request); };
      const finish = allow => { remove(); resolve(allow); };
      const timer = setTimeout(() => finish(false), 2000);
      requests.set(request, finish);
      run.abort.signal.addEventListener('abort', () => finish(false), { once: true });
      A.relay({ kind: 'quiz-claim', token: run.token, scope: run.scope, request, identity: run.identity });
    });
  }

  async function submit(run) {
    const button = uniqueButton(run.root, SUBMIT);
    if (!button || otherDialogs(run).length || attempts.has(run.key)) {
      setState(run, 'manual', '已核对填写，请检查测验并手动提交');
      return;
    }
    if (!await claim(run) || !alive(run) ||
        !run.plans.every((wanted, i) => matching(run.items[i], wanted)) || !F.enabled(button) ||
        otherDialogs(run).length) {
      if (alive(run)) setState(run, 'manual', '请检查当前测验的提交状态');
      return;
    }
    attempts.add(run.key);
    setState(run, 'confirming', '已请求提交，正在等待页面确认');
    button.click();
    const until = Date.now() + 10000;
    let confirmed = false;
    while (Date.now() < until && await delay(200, run.abort.signal) && alive(run, true)) {
      if (succeeded(run.root)) {
        setState(run, 'submitted', '测验提交已确认');
        return;
      }
      const dialog = confirmation(run);
      if (!confirmed && dialog && (sameQuestions(run) || run.items.every(item => !F.visible(item)))) {
        confirmed = true;
        dialog.click();
      }
    }
    if (alive(run, true)) setState(run, 'manual', '提交结果未确认，请检查页面，避免重复交卷');
  }

  async function process(run) {
    if (succeeded(run.root)) {
      attempts.add(run.key);
      setState(run, 'submitted', '页面显示测验已提交');
      return;
    }
    if (attempts.has(run.key)) {
      setState(run, 'manual', '已有提交记录，请检查结果');
      return;
    }
    if (otherDialogs(run).length) {
      setState(run, 'manual', '页面有待处理的对话框，请手动检查');
      return;
    }
    const s = A.settings();
    const direct = s.quizMode === 'direct';
    setState(run, 'answering');
    for (const item of run.items) {
      const meta = metadata(item);
      if (!meta.type) {
        questionStates.set(item, 'manual');
        setState(run, 'manual', '题型或选项未能完整识别，请手动作答');
        return;
      }
      if (meta.options.some(option => option.selected)) {
        questionStates.set(item, 'manual');
        setState(run, 'manual', '检测到已选答案，请在页面核对并继续处理');
        return;
      }
      questionStates.set(item, 'answering');
      let chosen = await answer(run, item, meta);
      if (!alive(run)) return;
      if (!chosen && direct) chosen = F.fallbackAnswer(meta.type, metadata(item).options);
      if (!chosen) {
        questionStates.set(item, 'manual');
        setState(run, 'manual', '缺少可核对的答案，请手动作答');
        return;
      }
      run.plans.push(chosen);
    }
    for (const [index, item] of run.items.entries()) {
      if (otherDialogs(run).length || !await fill(run, item, run.plans[index])) {
        if (alive(run)) {
          questionStates.set(item, 'manual');
          setState(run, 'manual', '页面未确认预期选项，请检查后手动处理');
        }
        return;
      }
      questionStates.set(item, 'filled');
    }
    if (!alive(run)) return;
    if (!F.maySubmit(run.scope, s.quizMode, s.autoQuizSubmit)) {
      setState(run, 'filled', '已核对填写，等待手动提交');
      return;
    }
    await submit(run);
  }

  function endRun() {
    if (!current) return;
    current.abort.abort();
    current = null;
  }

  function scan() {
    queued = false;
    if (!eligible()) {
      endRun();
      return;
    }
    const found = quizRoot();
    if (!found || (found.scope === 'popup' ? !A.settings().autoQuiz : !A.settings().quizFill)) {
      if (current?.scope === 'popup' && current.state !== 'submitted') {
        setState(current, 'manual', '弹题已关闭，页面未提供提交结果');
      }
      endRun();
      return;
    }
    if (current && current.root === found.root && current.token === A.token() &&
        current.config === config() && current.route === A.route()) {
      if (succeeded(found.root) && current.state !== 'submitted') {
        attempts.add(current.key);
        setState(current, 'submitted', '页面显示测验已提交');
      }
      if (['submitted', 'confirming'].includes(current.state) || sameQuestions(current)) return;
    }
    endRun();
    const items = currentQuestions(found.root);
    if (!items.length && !succeeded(found.root)) return;
    const signatures = items.map(signature);
    const identity = found.scope === 'popup' ? String(++nextId) : 'chapter';
    const key = A.token() + '|' + found.scope + '|' + (found.scope === 'chapter' ? 'chapter' : signatures.join('|'));
    const run = { ...found, items, signatures, identity, key,
      route: A.route(), token: A.token(), config: config(), abort: new AbortController(), plans: [] };
    current = run;
    process(run).catch(() => {
      if (alive(run, true)) setState(run, 'manual', '处理测验时页面状态发生变化，请手动检查');
    });
  }

  function schedule() {
    if (queued) return;
    queued = true;
    setTimeout(scan, 0);
  }

  function watch() {
    const prefs = A.settings();
    if (!A.topFrame && A.isActive() && prefs?.modQuiz && (prefs.autoQuiz || prefs.quizFill) && document.documentElement && !frameVisibility) {
      frameVisibility = new IntersectionObserver(entries => {
        inView = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0);
        watch();
      });
      frameVisibility.observe(document.documentElement);
    } else if (frameVisibility && (!A.isActive() || !prefs?.modQuiz || (!prefs.autoQuiz && !prefs.quizFill))) {
      frameVisibility.disconnect();
      frameVisibility = undefined;
      inView = false;
    }
    if (!eligible()) {
      observer?.disconnect();
      observer = undefined;
      endRun();
      return;
    }
    if (!observer) {
      observer = new MutationObserver(records => {
        if (records.some(record => !record.target.closest?.('#cxgPanel'))) schedule();
      });
      observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['class', 'hidden', 'aria-hidden', 'aria-checked', 'aria-selected', 'disabled', 'data-submit-state', 'data-quiz-result', 'open'] });
    }
    schedule();
  }

  function onManualInput(event) {
    if (!event.isTrusted || !current || !current.root.contains(event.target) ||
        !event.target.closest || current.state === 'submitted') return;
    const control = event.target.closest(ACTION);
    const choice = event.target.closest(CHOICE + ', label')?.closest(QUESTION);
    const submitting = control && SUBMIT.test(F.label(control));
    if (!choice && !submitting) return;
    if (submitting) attempts.add(current.key);
    current.abort.abort();
    setState(current, 'manual', '检测到手动操作，请继续在页面处理测验');
  }

  window.addEventListener('pointerdown', onManualInput, true);
  window.addEventListener('keydown', event => {
    if ([' ', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) onManualInput(event);
  }, true);
  document.addEventListener('DOMContentLoaded', watch, { once: true });
  A.subscribe(watch);
  A.subscribeMessage(event => {
    if (event.kind === 'quiz-grant') requests.get(event.request)?.(event.allow === true);
    if (event.kind !== 'diagnostic-request') return;
    const found = quizRoot();
    const items = found ? currentQuestions(found.root) : [];
    const summary = {
      frame: A.kind, scope: found?.scope || 'none', questions: items.length,
      structures: items.slice(0, 50).map(item => ({
        type: metadata(item).type || 'unknown', options: metadata(item).options.length,
        status: questionStates.get(item) || 'unhandled'
      })),
      status: current?.state || 'unhandled'
    };
    A.relay({ kind: 'diagnostic', token: A.token(), request: event.request, summary });
  });
})();
