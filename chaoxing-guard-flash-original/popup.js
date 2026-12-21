/** 学习通挂机守护 Flash - 弹窗设置（独立存储键，与完整版互不影响） */
const STORAGE_KEY = 'cx_flash_settings';
const DEFAULTS = {
  enabled: true,
  mouseSim: true,
  mouseInterval: 4,
  visibilitySpoof: true,
  autoResume: true,
  autoConfirm: true
};

const CHECKBOXES = ['enabled', 'mouseSim', 'visibilitySpoof', 'autoResume', 'autoConfirm'];

function save() {
  const s = Object.assign({}, DEFAULTS);
  CHECKBOXES.forEach((k) => { s[k] = document.getElementById(k).checked; });
  s.mouseInterval = Number(document.getElementById('mouseInterval').value);
  chrome.storage.local.set({ [STORAGE_KEY]: s });
}

function render(s) {
  CHECKBOXES.forEach((k) => {
    const el = document.getElementById(k);
    if (el) el.checked = !!s[k];
  });
  document.getElementById('mouseInterval').value = String(s.mouseInterval);
}

chrome.storage.local.get(STORAGE_KEY, (r) => {
  render(Object.assign({}, DEFAULTS, (r && r[STORAGE_KEY]) || {}));
});

[...CHECKBOXES, 'mouseInterval'].forEach((k) => {
  const el = document.getElementById(k);
  if (!el) return;
  el.addEventListener('change', save);
});
