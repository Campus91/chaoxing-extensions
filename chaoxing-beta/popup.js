(() => {
  'use strict';

  const { CHOICES, DEFAULTS, PROVIDERS, request, watch } = SuiteSettings;
  const byId = id => document.getElementById(id);
  const controls = byId('settingsControls');
  const mode = byId('quizMode');
  const provider = byId('aiProvider');
  const model = byId('aiModel');
  const key = byId('aiApiKey');
  const directDialog = byId('directConfirmDialog');
  const settingsResult = byId('settingsResult');
  const aiResult = byId('aiTestResult');
  const pending = new Map();
  const drafts = new Map();
  let state = null;
  let keyProvider;
  let modelProvider;
  let modelDirty = false;
  let modelWrite = Promise.resolve(true);
  let providerWrite = Promise.resolve(true);
  let keyWrite = Promise.resolve(true);
  let keyBusy = false;
  let confirming = false;
  let testing = false;

  function status(element, message = '', tone = '') {
    element.textContent = message;
    element.dataset.status = tone;
    element.hidden = !message;
  }

  function updateKeyButtons() {
    byId('aiStoreKey').disabled = keyBusy || !key.value.trim();
    byId('aiClearKey').disabled = keyBusy || !state?.aiConfigured || keyProvider !== state.aiProvider;
    byId('aiTest').disabled = testing || keyBusy;
  }

  function renderField(id, value) {
    const field = byId(id);
    if (field.type === 'checkbox') field.checked = value;
    else field.value = String(value);
  }

  function render(snapshot, error) {
    state = snapshot;
    controls.disabled = !snapshot;
    byId('retrySettings').hidden = Boolean(snapshot);
    if (!snapshot) {
      byId('masterState').textContent = '暂不可用';
      byId('masterState').dataset.active = 'no';
      status(settingsResult, error || '读取设置失败，请重试', 'error');
      return;
    }
    if (byId('retrySettings').dataset.retrying === 'true') status(settingsResult);
    for (const id of Object.keys(DEFAULTS)) {
      if (id !== 'aiModel') renderField(id, pending.get(id)?.value ?? snapshot[id]);
    }
    const selected = provider.value;
    if (keyProvider !== selected) {
      keyProvider = selected;
      key.value = drafts.get(selected) || '';
      status(aiResult);
    }
    if (modelProvider !== selected || !modelDirty) {
      modelProvider = selected;
      model.value = selected === snapshot.aiProvider ? snapshot.aiModel : PROVIDERS[selected];
      modelDirty = false;
    }
    const keyConfigured = selected === snapshot.aiProvider && snapshot.aiConfigured;
    byId('keyState').textContent = keyConfigured ? '已配置' : '尚未配置';
    key.placeholder = keyConfigured ? '输入新密钥可替换' : '输入新密钥';
    updateKeyButtons();

    const on = byId('enabled').checked;
    byId('masterState').textContent = on ? '已启用' : '已暂停';
    byId('masterState').dataset.active = on ? 'yes' : 'no';

    const direct = snapshot.quizMode === 'direct';
    byId('modeSummary').textContent = direct ? '直接提交' : '谨慎处理';
    byId('modeSummary').dataset.mode = snapshot.quizMode;
    byId('directState').hidden = !direct;
    byId('autoQuizSubmitRow').hidden = direct;
    byId('modeHint').textContent = direct
      ? '按当前开启的弹题作答和章节填写范围直接提交。'
      : '答案、选中状态或提交结果不明确时，停在当前页供你检查。';
  }

  const controller = watch(render);

  async function saveField(id, value) {
    const item = { value };
    pending.set(id, item);
    status(settingsResult);
    try {
      await controller.save({ [id]: value });
      return true;
    } catch (error) {
      status(settingsResult, error.message, 'error');
      return false;
    } finally {
      if (pending.get(id) === item) {
        pending.delete(id);
        if (state) render(state, '');
      }
    }
  }

  for (const id of Object.keys(DEFAULTS)) {
    if (['aiProvider', 'aiModel', 'quizMode'].includes(id)) continue;
    const field = byId(id);
    field.addEventListener('change', () => {
      const value = field.type === 'checkbox' ? field.checked :
        (typeof DEFAULTS[id] === 'number' ? Number(field.value) : field.value);
      void saveField(id, value);
    });
  }

  provider.addEventListener('change', () => {
    const selected = provider.value;
    if (!CHOICES.aiProvider.includes(selected)) return;
    const previousModelWrite = modelWrite;
    providerWrite = previousModelWrite.then(() => saveField('aiProvider', selected));
    renderField('aiProvider', selected);
    keyProvider = selected;
    key.value = drafts.get(selected) || '';
    modelProvider = selected;
    model.value = PROVIDERS[selected];
    modelDirty = false;
    byId('keyState').textContent = '正在读取';
    status(aiResult);
    updateKeyButtons();
  });

  model.addEventListener('input', () => { modelDirty = true; });
  function saveModel() {
    if (!modelDirty || !state) return modelWrite;
    const selected = modelProvider;
    const value = model.value.trim() || PROVIDERS[selected];
    modelDirty = false;
    const previousWrite = modelWrite;
    modelWrite = previousWrite.then(async () => {
      try {
        await request({ type: 'suite:settings:model', provider: selected, value }, '保存模型失败，请重试');
        await controller.refresh();
        return true;
      } catch (error) {
        status(aiResult, error.message, 'error');
        await controller.refresh();
        return false;
      }
    });
    return modelWrite;
  }
  model.addEventListener('change', () => { void saveModel(); });
  model.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void saveModel();
    }
  });

  function saveKey(clear = false) {
    if (keyBusy) return keyWrite;
    const selected = keyProvider;
    const value = clear ? '' : key.value.trim();
    if (!selected || (!value && !clear)) return Promise.resolve(false);
    keyBusy = true;
    updateKeyButtons();
    keyWrite = (async () => {
      try {
        await request({ type: 'suite:settings:key', provider: selected, value }, '保存 API Key 失败，请重试');
        if (drafts.get(selected)?.trim() === value || clear) drafts.delete(selected);
        if (keyProvider === selected && (key.value.trim() === value || clear)) key.value = '';
        await controller.refresh();
        if (keyProvider === selected) status(aiResult, clear ? '密钥已清除' : '密钥已保存', 'ok');
        return true;
      } catch (error) {
        if (keyProvider === selected) status(aiResult, error.message, 'error');
        return false;
      } finally {
        keyBusy = false;
        updateKeyButtons();
      }
    })();
    return keyWrite;
  }

  key.addEventListener('input', () => {
    drafts.set(keyProvider, key.value);
    updateKeyButtons();
  });
  key.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void saveKey();
    }
  });
  byId('aiStoreKey').addEventListener('click', () => { void saveKey(); });
  byId('aiClearKey').addEventListener('click', () => { void saveKey(true); });

  byId('aiTest').addEventListener('click', async () => {
    const selected = provider.value;
    const button = byId('aiTest');
    testing = true;
    button.textContent = '测试中…';
    updateKeyButtons();
    status(aiResult, '正在连接提供商…');
    try {
      if (!await providerWrite || !await saveModel()) return;
      if (keyProvider !== selected) return;
      if (key.value.trim() && !await saveKey()) return;
      await request({ type: 'ai', prompt: '收到请只回复两个字：成功' }, '测试连接失败，请重试');
      if (keyProvider === selected) status(aiResult, '连接成功', 'ok');
    } catch (error) {
      if (keyProvider === selected) status(aiResult, error.message, 'error');
    } finally {
      testing = false;
      button.textContent = '测试连接';
      updateKeyButtons();
    }
  });

  mode.addEventListener('change', () => {
    if (mode.value === 'direct' && state?.quizMode === 'cautious') {
      renderField('quizMode', state.quizMode);
      status(byId('directError'));
      directDialog.showModal();
      return;
    }
    if (mode.value === 'cautious') void saveField('quizMode', 'cautious');
  });

  byId('switchToCautious').addEventListener('click', async () => {
    if (await saveField('quizMode', 'cautious')) mode.focus();
  });
  directDialog.addEventListener('close', () => { mode.focus(); });
  directDialog.addEventListener('cancel', event => {
    if (confirming) event.preventDefault();
  });
  byId('confirmDirect').addEventListener('click', async () => {
    const confirm = byId('confirmDirect');
    const cancel = byId('cancelDirect');
    confirming = true;
    confirm.disabled = cancel.disabled = true;
    try {
      await request({ type: 'suite:settings:direct', confirmed: true }, '保存答题强度失败，请重试');
      await controller.refresh();
      directDialog.close('confirm');
    } catch (error) {
      status(byId('directError'), error.message, 'error');
    } finally {
      confirming = false;
      confirm.disabled = cancel.disabled = false;
    }
  });

  byId('retrySettings').addEventListener('click', async () => {
    const button = byId('retrySettings');
    button.dataset.retrying = 'true';
    button.disabled = true;
    try {
      await controller.refresh();
    } finally {
      button.disabled = false;
      delete button.dataset.retrying;
    }
  });

  byId('openSpace').addEventListener('click', async () => {
    const button = byId('openSpace');
    button.disabled = true;
    try {
      await request({ type: 'FOCUS_OR_OPEN_SPACE' }, '无法打开学习通空间，请重试');
      window.close();
    } catch (error) {
      status(settingsResult, error.message, 'error');
      button.disabled = false;
    }
  });
  window.addEventListener('pagehide', () => controller.close(), { once: true });
})();
