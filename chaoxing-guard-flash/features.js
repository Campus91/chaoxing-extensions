(() => {
  'use strict';

  const MODAL = 'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';
  const ACTION = 'button, a[href], input, select, textarea, [role="button"], [contenteditable="true"]';
  const PAUSE_WINDOW = 1200;
  const PLAY_TIMEOUT = 3000;
  const clean = text => text.replace(/\s+/g, '').replace(/[。！!，,：:]/g, '');
  const PLAYBACK_TEXT = new Set([
    '视频播放已暂停请点击继续播放', '播放已暂停请点击继续播放',
    '播放提示视频播放已暂停请点击继续播放'
  ]);

  function visible(node) {
    if (!node?.isConnected || node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    const style = getComputedStyle(node);
    return style.visibility === 'visible' && style.opacity !== '0' && node.getClientRects().length > 0;
  }

  function playbackPrompt() {
    const dialogs = [...document.querySelectorAll(MODAL)].filter(visible);
    if (dialogs.length !== 1) return null;
    const root = dialogs[0];
    const buttons = [...root.querySelectorAll(ACTION)].filter(visible);
    const [button] = buttons;
    if (buttons.length !== 1 || button.tagName !== 'BUTTON' || button.form ||
        button.matches(':disabled, [aria-disabled="true"]') || root.querySelector('form') ||
        clean(button.innerText) !== '继续播放') return null;
    const text = clean(root.innerText);
    if (!text.endsWith('继续播放') || !PLAYBACK_TEXT.has(text.slice(0, -'继续播放'.length))) return null;
    return { root, button };
  }

  function canClick(button) {
    const rect = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  }

  function sourceOf(video) {
    return video.srcObject || video.currentSrc || video.getAttribute('src');
  }

  // Record only a pause that follows observed playback of this source.
  function createVideoState(video, signal, report, isCurrent) {
    let source = sourceOf(video);
    let phase = !video.paused && !video.ended ? 'playing' : 'initial';
    let since = 0;
    let timer;
    let generation = 0;
    let lastInput = -Infinity;

    function reset(next) {
      generation++;
      clearTimeout(timer);
      phase = next;
      source = sourceOf(video);
    }

    function playing(event) {
      if (event.isTrusted && phase !== 'attempting') reset('playing');
    }

    function pause(event) {
      if (!event.isTrusted || phase !== 'playing') return;
      if (source !== sourceOf(video) || !source || video.error || video.ended ||
          video.seeking || performance.now() - lastInput < PAUSE_WINDOW) {
        reset('manual');
        return;
      }
      since = performance.now();
      phase = 'paused';
    }

    function userInput(event) {
      if (!event.isTrusted) return;
      const target = event.target;
      if (target instanceof Element && target.closest('#cxfPanel')) return;
      lastInput = performance.now();
      // A user can close a known playback prompt without opting out of resuming.
      if (phase === 'paused' && !(target instanceof Element && playbackPrompt()?.root.contains(target))) {
        reset('manual');
      }
    }

    video.addEventListener('playing', playing, { signal });
    video.addEventListener('pause', pause, { signal });
    for (const type of ['emptied', 'loadstart', 'ended', 'seeking', 'error']) {
      video.addEventListener(type, event => {
        if (event.isTrusted) reset(type === 'ended' ? 'ended' : 'manual');
      }, { signal });
    }
    for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, userInput, { signal, capture: true });
    signal.addEventListener('abort', () => reset('manual'), { once: true });

    return {
      canUsePrompt() {
        return phase === 'paused' && performance.now() - since <= PAUSE_WINDOW &&
          video.paused && !video.ended && !video.seeking && !video.error && source === sourceOf(video);
      },
      stillPaused() {
        return phase === 'paused' && video.paused && !video.ended && !video.seeking &&
          !video.error && source === sourceOf(video);
      },
      attempt() {
        if (phase !== 'paused' || !isCurrent() || !video.paused ||
            video.ended || video.seeking || video.error || source !== sourceOf(video)) return;
        const id = ++generation;
        phase = 'attempting';
        function finish(success) {
          if (id !== generation || signal.aborted) return;
          const resumed = success && isCurrent() && source === sourceOf(video) &&
            !video.paused && !video.ended && !video.error && !video.seeking;
          reset(resumed ? 'playing' : 'manual');
          if (resumed) report('resumed');
          else report('', 'failed');
        }
        timer = setTimeout(() => finish(false), PLAY_TIMEOUT);
        try {
          Promise.resolve(video.play()).then(() => finish(true), () => finish(false));
        } catch {
          finish(false);
        }
      }
    };
  }

  function createMouseActivity(interval, signal, report, isCurrent) {
    let timer;
    let pressed = false;
    let lastInput = -Infinity;
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'keydown', 'blur']) {
      window.addEventListener(type, event => {
        if (!event.isTrusted) return;
        if (type === 'pointerdown') pressed = true;
        if (type === 'pointerup' || type === 'pointercancel' || type === 'blur') pressed = false;
        lastInput = performance.now();
      }, { signal, capture: true });
    }
    function tick() {
      if (signal.aborted || !isCurrent()) return;
      const input = document.activeElement;
      if (!pressed && performance.now() - lastInput > PAUSE_WINDOW &&
          !input?.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])') &&
          ![...document.querySelectorAll(MODAL)].some(visible)) {
        const x = Math.round(innerWidth / 2);
        const y = Math.round(innerHeight / 2);
        document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, view: window }));
        report('mouseMoves');
      }
      if (!signal.aborted) timer = setTimeout(tick, interval * 1000);
    }
    timer = setTimeout(tick, interval * 1000);
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  }

  function createPlayback(video, settings, signal, report, isCurrent, attempted) {
    const state = createVideoState(video, signal, report, isCurrent);
    let known = null;
    let pending = null;
    let lastAttempt = null;
    let deadline;
    let scanTimer;
    const observer = new MutationObserver(schedule);

    function schedule() {
      if (scanTimer !== undefined) return;
      scanTimer = setTimeout(() => {
        scanTimer = undefined;
        inspect();
      }, 30);
    }

    function inspect() {
      if (signal.aborted || !isCurrent()) return;
      const now = performance.now();
      const prompt = playbackPrompt();
      if (known && visible(known.root) && prompt?.root !== known.root) known = null;
      if (lastAttempt && !visible(lastAttempt)) {
        attempted.delete(lastAttempt);
        lastAttempt = null;
      }
      if (pending && (!visible(pending) || now > deadline)) {
        if (now <= deadline && !visible(pending)) report('confirmed');
        pending = null;
      }
      if (known && (!visible(known.root) || now > known.until)) {
        const ready = now <= known.until && !visible(known.root);
        known = null;
        if (ready && settings.autoResume && state.stillPaused() &&
            ![...document.querySelectorAll(MODAL)].some(visible)) state.attempt();
      }
      if (!prompt || !state.canUsePrompt()) return;
      if (!known) known = { root: prompt.root, until: now + PLAY_TIMEOUT };
      if (!settings.autoConfirm || attempted.has(prompt.root) || !canClick(prompt.button)) return;
      attempted.set(prompt.root, true);
      lastAttempt = prompt.root;
      pending = prompt.root;
      deadline = now + PLAY_TIMEOUT;
      prompt.button.click();
      schedule();
    }

    video.addEventListener('pause', schedule, { signal });
    observer.observe(document.body, {
      subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['open', 'hidden', 'aria-hidden', 'aria-modal', 'disabled', 'aria-disabled', 'style', 'class']
    });
    signal.addEventListener('abort', () => {
      observer.disconnect();
      clearTimeout(scanTimer);
    }, { once: true });
  }

  globalThis.FlashFeatures = Object.freeze({ createMouseActivity, createPlayback, createVideoState });
})();
