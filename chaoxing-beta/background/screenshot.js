'use strict';

const captureWatches = new Set();

chrome.tabs.onActivated.addListener(({ windowId }) => {
  for (const watch of captureWatches) if (watch.windowId === windowId) watch.changed = true;
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading' || change.url) {
    for (const watch of captureWatches) if (watch.tabId === tabId) watch.changed = true;
  }
});
chrome.tabs.onRemoved.addListener(tabId => {
  for (const watch of captureWatches) if (watch.tabId === tabId) watch.changed = true;
});
chrome.windows.onFocusChanged.addListener(windowId => {
  for (const watch of captureWatches) if (watch.windowId !== windowId) watch.changed = true;
});

async function canCapture(context, watch) {
  if (watch.changed) return false;
  const [target, window] = await Promise.all([
    chrome.tabs.get(watch.tabId),
    chrome.windows.get(watch.windowId)
  ]);
  return !watch.changed && target.active && window.focused && target.windowId === watch.windowId &&
    target.url?.split('#')[0] === context.tabUrl.href.split('#')[0];
}

async function captureClip(message, context) {
  const watch = { tabId: context.tab.id, windowId: context.tab.windowId, changed: false };
  const rect = message.rect;
  if (!isRecord(rect)) return denied('截图区域无效');
  const { x, y, w, h } = rect;
  const viewportWidth = rect.viewportWidth ?? message.viewportWidth;
  const viewportHeight = rect.viewportHeight ?? message.viewportHeight;
  if (![x, y, w, h, viewportWidth, viewportHeight].every(Number.isFinite) ||
      w <= 0 || h <= 0 || viewportWidth <= 0 || viewportHeight <= 0 ||
      viewportWidth > 30_000 || viewportHeight > 30_000) return denied('截图坐标或视口尺寸无效');

  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(viewportWidth, x + w);
  const bottom = Math.min(viewportHeight, y + h);
  if (right <= left || bottom <= top) return denied('题目区域在当前可视范围之外');

  captureWatches.add(watch);
  let bitmap;
  try {
    if (!await canCapture(context, watch)) return denied('请将课程标签页保持在当前可见窗口');
    let dataUrl;
    try {
      dataUrl = await chrome.tabs.captureVisibleTab(watch.windowId, { format: 'png' });
    } catch {
      return denied('截图不可用，请在当前课程页点击工具栏扩展后重试');
    }
    if (!await canCapture(context, watch)) return denied('截图期间课程标签页已切换');

    bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const sx = bitmap.width / viewportWidth;
    const sy = bitmap.height / viewportHeight;
    if (Math.abs(sx / sy - 1) > 0.12) return denied('课程窗口尺寸已变化，请重新识别题目');

    const bx = Math.floor(left * sx);
    const by = Math.floor(top * sy);
    const bw = Math.min(bitmap.width - bx, Math.ceil(right * sx) - bx);
    const bh = Math.min(bitmap.height - by, Math.ceil(bottom * sy) - by);
    if (bw * bh > 6_000_000 || bw <= 0 || bh <= 0) return denied('截图区域尺寸无效');
    const canvas = new OffscreenCanvas(bw, bh);
    canvas.getContext('2d').drawImage(bitmap, bx, by, bw, bh, 0, 0, bw, bh);
    const png = await canvas.convertToBlob({ type: 'image/png' });
    const bytes = new Uint8Array(await png.arrayBuffer());
    const chunks = [];
    const chunkSize = 8192;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
    }
    if (!await canCapture(context, watch)) return denied('截图期间课程标签页已切换');
    return { ok: true, dataUrl: 'data:image/png;base64,' + btoa(chunks.join('')) };
  } catch {
    return denied('课程截图失败，请确认题目和窗口仍然可见');
  } finally {
    bitmap?.close();
    captureWatches.delete(watch);
  }
}

async function recognizeOCR(message, context) {
  const capture = await captureClip(message, context);
  if (!capture.ok) return capture;
  try {
    const response = await fetch('http://127.0.0.1:1224/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64: capture.dataUrl.split(',')[1] }),
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) return denied('本机 OCR 服务拒绝请求');
    const output = JSON.parse(await boundedText(response, 1_000_000));
    const lines = Array.isArray(output.data)
      ? output.data.map(line => line?.text).filter(text => typeof text === 'string' && text.trim())
      : [];
    return lines.length ? { ok: true, text: lines.join(' ').slice(0, 8_000) } : denied('本机 OCR 未识别到文字');
  } catch {
    return denied('无法连接本机 Umi-OCR（1224）');
  }
}
