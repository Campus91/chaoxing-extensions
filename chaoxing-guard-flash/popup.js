(() => {
  'use strict';
  const root = document.querySelector('#settings');
  const status = document.querySelector('#status');
  let saveError = '';
  const controls = FlashPanel.controls(root, async (key, value) => {
    saveError = '';
    status.textContent = '正在保存';
    try {
      await storage.save(key, value);
      status.textContent = '设置已保存';
    } catch (error) {
      saveError = error.message;
      status.textContent = saveError;
    }
  });
  const storage = FlashSettings.watch((settings, error) => {
    controls.render(settings);
    status.textContent = error || saveError || (settings ? '' : '等待设置');
  });
})();
