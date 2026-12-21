(() => {
  'use strict';
  if (location.hostname !== 'www.doubao.com' || !/^\/chat(?:\/|$)/.test(location.pathname)) return;
  const EDITOR = 'div.tiptap[contenteditable="true"], div.ProseMirror[contenteditable="true"]';
  const SEND = '[data-testid="chat_input_send_button"]';
  const SENT = '[data-testid="send_message"]';
  const RECEIVED = '[data-testid="receive_message"]';
  const THINKING = '[data-plugin-identifier*="thinking"], [data-testid*="reasoning" i], [data-testid*="thinking" i], [class*="thinking-container"]';
  const BUSY = '[aria-label*="停止"], [aria-label*="stop" i], [data-testid*="stop" i], [aria-busy="true"], [data-testid*="loading" i]';
  const FINISHED = '[data-testid*="copy" i], [aria-label="复制"], [aria-label="Copy"]';
  const STATUS = '[data-testid*="feedback" i], [data-testid*="retry" i], [aria-label="重新生成"], [aria-label="Regenerate"]';
  const ATTACHMENT = 'img, [data-testid*="attachment" i]';
  let active = false;

  const normalize = text => String(text || '').trim().replace(/\s+/g, ' ');
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const rendered = el => !!el?.isConnected && !!el.getClientRects().length &&
    getComputedStyle(el).visibility === 'visible' && !el.closest('[hidden], [aria-hidden="true"]');
  const listed = selector => [...document.querySelectorAll(selector)].filter(rendered);
  const canSend = element => rendered(element) && !element.matches(':disabled, [aria-disabled="true"]');

  async function type(editor, text) {
    editor.focus();
    const clipboard = new DataTransfer();
    clipboard.setData('text/plain', text);
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }));
    await wait(200);
    if (normalize(editor.textContent) === normalize(text)) return true;
    if (normalize(editor.textContent)) return false;
    document.execCommand('insertText', false, text);
    await wait(160);
    return normalize(editor.textContent) === normalize(text);
  }

  async function attach(editor, group, dataUrl) {
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl) || dataUrl.length > 8000000) return false;
    const before = new Set(group.querySelectorAll(ATTACHMENT));
    const encoded = dataUrl.slice('data:image/png;base64,'.length);
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'question.png', { type: 'image/png' }));
    editor.focus();
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      await wait(250);
      if ([...group.querySelectorAll(ATTACHMENT)].some(node => !before.has(node) && rendered(node)) &&
          listed(SEND).filter(canSend).length === 1) return true;
    }
    return false;
  }

  function extractText(node) {
    const clone = node.cloneNode(true);
    clone.querySelectorAll(THINKING + ', button, [role="button"], [aria-hidden="true"], script, style').forEach(el => el.remove());
    return normalize(clone.textContent);
  }

  async function waitAnswer(question) {
    const end = Date.now() + 90000;
    let last = null;
    let stable = 0;
    let generationObserved = false;
    while (Date.now() < end) {
      await wait(650);
      const sent = listed(SENT);
      const received = listed(RECEIVED);
      if (sent.length > 1 || received.length > 1 || (sent.length === 1 && !normalize(sent[0].textContent).includes(normalize(question)))) return null;
      const busy = listed(BUSY).length > 0;
      if (busy && sent.length === 1) generationObserved = true;
      if (sent.length !== 1 || received.length !== 1 || busy ||
          !(sent[0].compareDocumentPosition(received[0]) & Node.DOCUMENT_POSITION_FOLLOWING)) {
        stable = 0;
        continue;
      }
      const result = received[0];
      const done = [...result.querySelectorAll(FINISHED + ', ' + STATUS)].some(rendered);
      const text = extractText(result);
      if (!text || (!done && !generationObserved)) {
        stable = 0;
        continue;
      }
      stable = text === last ? stable + 1 : 0;
      last = text;
      if (stable >= 4) return text.slice(0, 4000);
    }
    return null;
  }

  async function ask(message) {
    const question = String(message.question || '');
    if (!question.trim() || question.length > 3500) return { ok: false, error: '豆包问题格式无效' };
    if (document.querySelector(SENT + ', ' + RECEIVED) || listed(BUSY).length) {
      return { ok: false, error: '豆包页面已有对话或仍在处理' };
    }
    const editors = listed(EDITOR);
    if (editors.length !== 1 || normalize(editors[0].textContent)) return { ok: false, error: '豆包输入区不可用或已有草稿' };
    const editor = editors[0];
    const group = editor.closest('form, [data-testid*="chat_input"]') || editor.parentElement.parentElement;
    if (group.querySelector(ATTACHMENT)) return { ok: false, error: '豆包输入区已有附件' };
    if (!await type(editor, question)) return { ok: false, error: '无法核对豆包输入内容' };
    if (message.imageDataUrl && !await attach(editor, group, String(message.imageDataUrl))) {
      return { ok: false, error: '豆包未确认图片已添加' };
    }
    const buttons = listed(SEND).filter(canSend);
    if (buttons.length !== 1 || document.querySelector(SENT + ', ' + RECEIVED) ||
        normalize(editor.textContent) !== normalize(question)) {
      return { ok: false, error: '无法确认豆包发送状态' };
    }
    buttons[0].click();
    const text = await waitAnswer(question);
    return text ? { ok: true, text } : { ok: false, error: '未获得可确认的完整豆包回复' };
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    if (message?.type === 'cxg-doubao-ping') {
      respond({ ok: true });
      return false;
    }
    if (message?.type !== 'cxg-doubao-ask') return false;
    if (active) {
      respond({ ok: false, error: '豆包仍在处理其他请求' });
      return false;
    }
    active = true;
    ask(message).catch(() => ({ ok: false, error: '豆包页面暂不可用' })).then(result => {
      active = false;
      respond(result);
    });
    return true;
  });
})();