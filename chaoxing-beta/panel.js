(() => {
  'use strict';

  const markup = [
    '<header class="cxg-header">',
    '<div class="cxg-header-title"><i class="cxg-mark" aria-hidden="true"></i><h2 id="cxgTitle">学习助手</h2></div>',
    '<button type="button" class="cxg-fold" aria-label="折叠面板" aria-controls="cxgBody" aria-expanded="true"><i aria-hidden="true"></i></button>',
    '</header>',
    '<div class="cxg-alert" hidden><strong>直接提交已启用</strong><button type="button" class="cxg-exit">切回谨慎</button></div>',
    '<div id="cxgBody" class="cxg-body">',
    '<div class="cxg-progress-head"><span>视频进度</span><strong class="cxg-percent">—</strong></div>',
    '<progress class="cxg-progress" max="100" value="0" aria-label="平均视频进度"></progress>',
    '<p class="cxg-task"></p>',
    '<div class="cxg-status" aria-live="polite"></div>',
    '<button type="button" class="cxg-cancel" hidden>取消本章自动切换</button>',
    '<div class="cxg-controls">',
    '<label><span>倍速</span><select data-field="speed"><option value="1">1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="1.75">1.75×</option><option value="2">2×</option><option value="4">4×</option><option value="8">8×</option><option value="16">16×</option></select></label>',
    '<label><span>切节条件</span><select data-field="autoNextMode"><option value="taskdone">任务完成</option><option value="ended">播放结束</option><option value="off">关闭</option></select></label>',
    '<label><span>切换等待</span><select data-field="nextDelay"><option value="1">1 秒</option><option value="1.5">1.5 秒</option><option value="2.5">2.5 秒</option><option value="5">5 秒</option></select></label>',
    '<label class="cxg-quiet"><input type="checkbox" data-field="muted">静音</label>',
    '</div>',
    '<p class="cxg-error" role="status" hidden></p>',
    '<details class="cxg-diagnostics"><summary>运行记录</summary>',
    '<div class="cxg-actions"><button type="button" class="cxg-copy">复制日志</button><button type="button" class="cxg-report">题目结构</button></div>',
    '<p class="cxg-feedback" role="status"></p>',
    '<pre class="cxg-log" tabindex="0"></pre>',
    '<textarea readonly class="cxg-report-output" rows="4" hidden aria-label="题目结构报告"></textarea>',
    '<button type="button" class="cxg-copy-report" hidden>复制结构报告</button>',
    '</details></div>'
  ].join('');

  function create(actions) {
    const root = document.createElement('section');
    root.id = 'cxgPanel';
    root.setAttribute('aria-labelledby', 'cxgTitle');
    root.innerHTML = markup;
    document.body.append(root);

    const select = selector => root.querySelector(selector);
    const body = select('.cxg-body');
    const toggle = select('.cxg-fold');
    const alert = select('.cxg-alert');
    const status = select('.cxg-status');
    const progress = select('.cxg-progress');
    const percent = select('.cxg-percent');
    const task = select('.cxg-task');
    const error = select('.cxg-error');
    const cancel = select('.cxg-cancel');
    const report = select('.cxg-report');
    const logs = select('.cxg-log');
    const feedback = select('.cxg-feedback');
    const reportOutput = select('.cxg-report-output');
    const copyReport = select('.cxg-copy-report');
    const fields = [...root.querySelectorAll('[data-field]')];
    let view;
    let pending = 0;
    let localError = '';
    let clock;
    let drag;

    function setText(node, text) {
      if (node.textContent !== text) node.textContent = text;
    }

    function paint() {
      if (!view) return;
      const { settings, chapter, deadline, settingsError, dumpBusy } = view;
      const state = SuiteCourseFeatures.assessment(chapter?.frames || new Map(), settings.autoNextMode);
      const percentValue = state.media.length ? Math.round(
        state.media.reduce((sum, item) => sum + item.progress, 0) / state.media.length
      ) : null;
      const quiz = [...(chapter?.frames.values() || [])].map(row => row.quizState).filter(Boolean);
      const waiting = quiz.find(item => item.state === 'manual') || quiz.find(item => item.state === 'filled') ||
        quiz.find(item => item.state === 'confirming') || quiz.find(item => item.state === 'answering');
      alert.hidden = settings.quizMode !== 'direct';
      progress.value = percentValue ?? 0;
      setText(percent, percentValue === null ? '—' : percentValue + '%');
      setText(task, state.tasks ? '平台任务点　' + state.complete + ' / ' + state.tasks :
        state.media.length > 1 ? state.media.length + ' 个视频，显示平均进度' : '等待平台任务状态');
      let message = '等待课程内容';
      if (waiting) {
        message = waiting.reason || '正在核对题目';
      } else if (deadline && !body.hidden) {
        message = '将在 ' + Math.max(0, Math.ceil((deadline - Date.now()) / 100) / 10).toFixed(1) + ' 秒后切换';
      } else if (deadline) {
        message = '即将切换下一节';
      } else if (chapter?.phase === 'navigating') {
        message = '正在切换章节';
      } else if (chapter?.cancelled) {
        message = '本章自动切换已取消';
      } else if (state.quizDone) {
        message = '测验提交已确认';
      } else if (state.hasQuiz) {
        message = '本章有测验，请查看章节内容';
      } else if (state.allEnded) {
        message = '视频播放结束';
      } else if (state.media.length) {
        message = '本章学习中';
      }
      setText(status, message);
      status.classList.toggle('cxg-needs-attention', !!waiting && waiting.state !== 'answering');
      cancel.hidden = !deadline;
      report.disabled = dumpBusy;
      error.hidden = !settingsError && !localError;
      setText(error, localError || (settingsError ? '设置同步失败，请打开工具栏重试' : ''));
      for (const input of fields) {
        const value = settings[input.dataset.field];
        if (input.type === 'checkbox') input.checked = !!value;
        else if (input.value !== String(value)) input.value = String(value);
        input.disabled = !settings.modBasic || pending > 0;
      }
      select('.cxg-exit').disabled = pending > 0;
      const rows = view.logs.map(entry =>
        '[' + new Date(entry.time).toLocaleTimeString('zh-CN', { hour12: false }) + '] ' + entry.message);
      setText(logs, rows.join('\n') || '暂无运行记录');
      clearTimeout(clock);
      if (deadline && !body.hidden && deadline > Date.now()) clock = setTimeout(paint, 100);
    }

    async function save(patch) {
      pending++;
      localError = '';
      paint();
      try {
        const result = await actions.save(patch);
        if (result?.ok === false) throw new Error();
      } catch {
        localError = '保存失败，请重试';
      } finally {
        pending--;
        paint();
      }
    }

    async function copy(text) {
      try {
        await actions.copy(text);
        setText(feedback, '已复制');
      } catch {
        setText(feedback, '复制失败，请选中文字后手动复制');
      }
    }

    for (const input of fields) {
      input.addEventListener('change', () => {
        const key = input.dataset.field;
        const value = input.type === 'checkbox' ? input.checked :
          ['speed', 'nextDelay'].includes(key) ? Number(input.value) : input.value;
        save({ [key]: value });
      });
    }
    toggle.addEventListener('click', () => {
      body.hidden = !body.hidden;
      toggle.setAttribute('aria-expanded', String(!body.hidden));
      toggle.setAttribute('aria-label', body.hidden ? '展开面板' : '折叠面板');
      paint();
    });
    cancel.addEventListener('click', actions.cancel);
    report.addEventListener('click', () => {
      setText(feedback, '正在汇总题目结构');
      actions.diagnostic();
    });
    select('.cxg-exit').addEventListener('click', () => save({ quizMode: 'cautious' }));
    select('.cxg-copy').addEventListener('click', () => copy(logs.textContent));
    copyReport.addEventListener('click', () => copy(reportOutput.value));

    const header = select('.cxg-header');
    header.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest('button')) return;
      const { left, top } = root.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - left, y: event.clientY - top };
      header.setPointerCapture(event.pointerId);
    });
    header.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      root.style.right = 'auto';
      root.style.left = Math.max(0, Math.min(innerWidth - root.offsetWidth, event.clientX - drag.x)) + 'px';
      root.style.top = Math.max(0, Math.min(innerHeight - root.offsetHeight, event.clientY - drag.y)) + 'px';
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      header.addEventListener(type, () => { drag = null; });
    }

    return {
      update(state) { view = state; paint(); },
      setDiagnostic(text) {
        reportOutput.value = text;
        reportOutput.hidden = false;
        copyReport.hidden = false;
        setText(feedback, '题目结构已生成');
      },
      destroy() { clearTimeout(clock); root.remove(); }
    };
  }

  globalThis.SuiteCoursePanel = Object.freeze({ create });
})();
