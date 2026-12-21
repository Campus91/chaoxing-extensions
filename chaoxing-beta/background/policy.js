'use strict';

const CX_MATCH = '*://*.chaoxing.com/*';
const COURSE = SuiteSettings.classifyCourseURL;
const MOOC_HOST = /^mooc\d*(?:-ans|-api)?\.chaoxing\.com$/i;
const SPACE_HOST = /^i\d*(?:\.(?:mooc|fanya))?\.chaoxing\.com$/i;

function webUrl(value, base) {
  if (typeof value !== 'string' || value.length > 12_000) return null;
  try {
    const url = new URL(value, base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    return url;
  } catch {
    return null;
  }
}

function chaoxingUrl(value, base) {
  const url = webUrl(value, base);
  return url && /^(?:[a-z0-9-]+\.)*chaoxing\.com$/i.test(url.hostname) ? url : null;
}

function spacePage(url) {
  return url && SPACE_HOST.test(url.hostname) && /^(?:\/$|\/(?:base|space)(?:\/|$))/i.test(url.pathname);
}

function senderContext(sender) {
  if (sender.id !== chrome.runtime.id || (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return {};
  if (sender.url === chrome.runtime.getURL('popup.html')) return { popup: true };
  const page = chaoxingUrl(sender.url);
  const tabUrl = chaoxingUrl(sender.tab?.url);
  if (!page || !tabUrl || (sender.origin && sender.origin !== page.origin) ||
      !Number.isInteger(sender.tab?.id) || !Number.isInteger(sender.frameId)) return {};
  const top = sender.frameId === 0 && page.href.split('#')[0] === tabUrl.href.split('#')[0];
  if (sender.frameId === 0 && !top) return {};
  const space = top && spacePage(page) ? page : null;
  const course = COURSE(tabUrl.href) === 'course' && (top || Boolean(COURSE(page.href)));
  return { page, tabUrl, top, space, course, tab: sender.tab };
}

function isEvent(event) {
  return isRecord(event) && typeof event.kind === 'string' &&
    /^[a-z][a-zA-Z0-9:-]{0,39}$/.test(event.kind) && JSON.stringify(event).length <= 24_576;
}

function allowedProxyUrl(url, method, origin) {
  if (!url || url.protocol !== 'https:') return false;
  const { hostname, pathname } = url;
  const path = pathname.replace(/\/$/, '');
  if (method === 'POST') {
    return hostname === 'mooc2-ans.chaoxing.com' && path.toLowerCase() === '/mooc2-ans/visit/courselistdata';
  }
  if (method !== 'GET') return false;
  if (MOOC_HOST.test(hostname)) {
    return /^\/(?:mooc-ans\/)?(?:mooc2\/)?work\/(?:stu-work|task-work|task|taskref|list|view|doHomeWorkNew|doHomeWork|selectWorkQuestion)$/i.test(path) ||
      /^\/(?:mooc2-ans\/|mooc-ans\/)?(?:visit\/(?:stucoursemiddle|interaction)|mycourse\/(?:studentstudy|stu))$/i.test(path) ||
      /^\/(?:mooc2-ans\/|mooc-ans\/)?coursedata\/(?:stu-datalist|get-preview-url|preview-coursedata)$/i.test(path);
  }
  if (url.origin === origin) {
    return /^\/(?:base\/(?:tNotice|tMsg|notice|message|inbox)|message(?:\/(?:list|inbox|notice))?)$/i.test(path);
  }
  return /^(?:notice|message)\.chaoxing\.com$/i.test(hostname) &&
    /^\/(?:notice|message|inbox)(?:\/(?:list|inbox|notice))?$/i.test(path);
}
