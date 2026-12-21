(() => {
  'use strict';

  const KEYS = {
    order: 'cxr.courseOrder.v1',
    hidden: 'cxr.hiddenCourses.v1',
    ui: 'cxr.ui.v1',
    works: 'cxr.cache.works.v1',
    messages: 'cxr.cache.msg.v1',
    links: 'cxr.msgLinks.v1',
    profile: 'cxr.profile.v1',
    chapters: 'cxr.chapterCourses.v1',
    deadlines: 'cxr.deadlineExact.v1',
  };
  const LEGACY_OWNER = 'cxr.legacyOwner.v1';
  const WORK_TTL = 90_000;
  const MESSAGE_TTL = 300_000;
  const DETAIL_TTL = 600_000;
  const DAY = 86_400_000;
  const CHINA_OFFSET = 8 * 3_600_000;
  const STU_WORK_URL = 'https://mooc1-api.chaoxing.com/work/stu-work';
  const COURSE_LIST_URL = 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/courselistdata';
  const MIDDLE_URL = 'https://mooc1.chaoxing.com/visit/stucoursemiddle';
  const WORK_LIST_URL = 'https://mooc1.chaoxing.com/mooc2/work/list';
  const LOGIN_PAGE_URL = 'https://passport2.chaoxing.com/login?fid=&newversion=true&refer=https%3A%2F%2Fi.chaoxing.com';
  const TABS = { work: '作业', data: '课程资料', chapter: '章节', msg: '消息', settings: '设置' };
  const SORT = { 'deadline-asc': '截止最早优先', 'deadline-desc': '截止最晚优先', default: '按课程分组' };
  const courseKey = (item) => item.courseId + '_' + item.clazzId;
  const deadlineKey = (work) => courseKey(work) + '_' + work.workId;
  const intlDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });

  function supportedSpace(url) {
    return /^i\d*(?:\.(?:mooc|fanya))?\.chaoxing\.com$/i.test(url.hostname) &&
      /^(?:\/$|\/(?:base|space)(?:\/|$))/.test(url.pathname);
  }

  function accountKey(host, account) {
    const uid = String(account || '').trim();
    return /^\d{1,24}$/.test(uid) ? host.toLowerCase() + '|' + uid : '';
  }

  function scopedKey(key, account) {
    return account ? key + '.' + encodeURIComponent(account) : '';
  }

  function siteDate(year, month, day, hour, minute, second) {
    const values = [year, month - 1, day, hour, minute, second].map(Number);
    const t = Date.UTC(...values);
    const d = new Date(t);
    const actual = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()];
    return values.every((v, i) => v === actual[i]) ? t - CHINA_OFFSET : null;
  }

  function parseDeadline(text, { now = Date.now(), estimate, expired = false } = {}) {
    text = String(text || '').trim();
    if (/^(?:(?:作业)?截止时间\s*[：:]\s*)?(无截止时间|不限(?:时|时间)?|长期有效|未设置(?:截止时间)?|无)$/.test(text) ||
        /截止时间\s*[：:]\s*(无截止时间|不限(?:时|时间)?|长期有效|未设置(?:截止时间)?|无)(?![年月日\d])/.test(text)) {
      return { kind: 'none' };
    }
    const m = /(?:截止(?:时间)?\s*[：:]?\s*)?(?:(20\d{2})\s*[-/.年]\s*)?(\d{1,2})\s*[-/.月]\s*(\d{1,2})日?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(text);
    if (!m) return { kind: expired ? 'expired' : 'unknown' };
    const [, year, month, day, hour, minute, second = 0] = m;
    const anchor = Number.isFinite(estimate) ? estimate : now;
    const referenceYear = new Date(anchor + CHINA_OFFSET).getUTCFullYear();
    const years = year ? [Number(year)] : [referenceYear, referenceYear - 1, referenceYear + 1];
    const candidates = years.map((y) => siteDate(y, month, day, hour, minute, second)).filter(Number.isFinite);
    if (!candidates.length) return { kind: expired ? 'expired' : 'unknown' };
    if (!Number.isFinite(estimate) && expired && !year) {
      const past = candidates.filter((value) => value <= now).sort((a, b) => b - a);
      if (past.length) return { kind: 'time', at: past[0] };
    }
    candidates.sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor));
    return { kind: 'time', at: candidates[0] };
  }

  function deadlineFromList(text, now, expired) {
    const timing = parseDeadline(text, { now, expired: false });
    if (timing.kind !== 'unknown') return timing;
    const remaining = parseRemainMs(text);
    if (expired || remaining === 0) return { kind: 'expired' };
    return Number.isFinite(remaining)
      ? { kind: 'time', at: now + remaining, approximate: true }
      : { kind: 'unknown' };
  }

  function fresh(cache, ttl, now = Date.now()) {
    return !!cache && Number.isFinite(cache.ts) && now >= cache.ts && now - cache.ts < ttl;
  }

  function exactCompatible(current, cached, now = Date.now()) {
    return fresh(cached, DETAIL_TTL, now) && (current.kind === 'unknown' && cached.hint === 'unknown' ||
      current.kind === 'time' && current.approximate && cached.value?.kind === 'time' &&
        Math.abs(cached.value.at - current.at) <= 90_000);
  }

  function requestScope(session, signal) {
    const assert = () => {
      if (session.signal.aborted || signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    };
    const run = async (operation) => {
      assert();
      const value = await operation();
      assert();
      return value;
    };
    return { signal, assert, run, valid: () => !session.signal.aborted && !signal.aborted };
  }

  function oldPreference(key, value) {
    if (key === KEYS.ui) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      return {
        tab: Object.hasOwn(TABS, value.tab) ? value.tab : 'work',
        sortMode: Object.hasOwn(SORT, value.sortMode) ? value.sortMode : 'deadline-asc',
        onlyPending: value.onlyPending === true,
        courseFilter: typeof value.courseFilter === 'string' && /^\d*_\d*$/.test(value.courseFilter) ? value.courseFilter : '',
      };
    }
    if (![KEYS.order, KEYS.hidden, KEYS.chapters].includes(key) || !Array.isArray(value)) return null;
    return [...new Set(value.filter((item) => typeof item === 'string' && /^\d+_\d+$/.test(item)))];
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { KEYS, supportedSpace, accountKey, scopedKey, parseDeadline, deadlineFromList, fresh,
      exactCompatible, oldPreference, requestScope };
    return;
  }

  if (window !== window.top || !supportedSpace(location) || !globalThis.SuiteSettings) return;
  const settings = globalThis.SuiteSettings;
  const ORIGINAL_KEY = 'cxrOriginalView';
  let optOut = new URL(location.href).searchParams.get('cxrevamp') === 'off';
  try {
    if (optOut) sessionStorage.setItem(ORIGINAL_KEY, '1');
    optOut ||= sessionStorage.getItem(ORIGINAL_KEY) === '1';
  } catch {}
  if (optOut) return;

  const icons = {
    logo: '<path d="m2 9 10-5 10 5-10 5-10-5Z"/><path d="M6 11v5c3 3 9 3 12 0v-5m4-2v6"/>',
    work: '<rect x="5" y="5" width="14" height="16" rx="2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6m-6 4h6"/>',
    data: '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    chapter: '<path d="M12 6c-3-3-8-3-10-2v15c3-1 7-1 10 2 3-3 7-3 10-2V4c-2-1-7-1-10 2Zm0 0v15"/>',
    msg: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.7-4A8.5 8.5 0 1 1 21 11.5Z"/><path d="M8 11h9m-9 4h5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="m9 3-.6 2.6L6 7l-2.5-.6L2 9l1.9 2v2L2 15l1.5 2.6L6 17l2.4 1.4L9 21h6l.6-2.6L18 17l2.5.6L22 15l-1.9-2v-2L22 9l-1.5-2.6L18 7l-2.4-1.4L15 3Z"/>',
    refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5 9a8 8 0 0 1 13-3l2 3m-16 6 2 3a8 8 0 0 0 13-3"/>',
    external: '<path d="M13 4h7v7m0-7-9 9m7 0v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/>',
    search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
    right: '<path d="m10 6 6 6-6 6"/>',
    back: '<path d="m11 5-7 7 7 7M4 12h16"/>',
    up: '<path d="m6 12 6-6 6 6m-6-6v13"/>',
    down: '<path d="m6 12 6 6 6-6m-6 6V5"/>',
    user: '<circle cx="12" cy="8" r="3.5"/><path d="M4.5 21v-2a6 6 0 0 1 6-6h3a6 6 0 0 1 6 6v2"/>',
    warning: '<path d="M12 3 2 20h20L12 3Zm0 6v4m0 3v.1"/>',
    file: '<path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm7 0v6h5m-9 4h5m-5 4h5"/>',
    video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3Z"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9" r="1"/><path d="m3 17 5-5 3 3 4-5 6 7"/>',
    audio: '<path d="M4 13v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="12" width="5" height="8" rx="2"/><rect x="16" y="12" width="5" height="8" rx="2"/>',
    star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-3-5.5 3 1-6.2L3 9.6l6.2-.9L12 3Z"/>',
    eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    check: '<path d="m5 12 4 4 10-10"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    grip: '<path d="M8 6h.1m8 0h.1M8 12h.1m8 0h.1M8 18h.1m8 0h.1"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    shield: '<path d="M12 3 4 6v5c0 5 3 8 8 10 5-2 8-5 8-10V6Zm-3 9 2 2 4-4"/>',
  };

  function el(tag, attributes = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) {
      if (value == null) continue;
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    node.append(...children.filter(Boolean));
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({
      viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false',
    })) svg.setAttribute(key, value);
    svg.innerHTML = icons[name] || icons.file;
    return svg;
  }

  function button(label, action, { type = '', glyph, key, disabled, compact = false, pressed } = {}) {
    return el('button', {
      class: 'cxr-button' + (type ? ' cxr-' + type : '') + (compact ? ' cxr-icon-button' : ''),
      type: 'button', title: compact ? label : null, 'aria-label': compact ? label : null,
      'aria-pressed': pressed, 'data-focus': key, disabled: disabled ? '' : null, onclick: action,
    }, [glyph && icon(glyph), !compact && el('span', { text: label })]);
  }

  function httpsUrl(value, base = location.href, siteOnly = false) {
    try {
      if (typeof value !== 'string' || !value || /^\s*(?:javascript|data|blob):/i.test(value)) return '';
      const url = new URL(value.replace(/&amp;/g, '&'), base);
      if (url.protocol !== 'https:' || url.username || url.password || (siteOnly && !/(^|\.)chaoxing\.com$/.test(url.hostname))) return '';
      return url.href;
    } catch {
      return '';
    }
  }

  function loginResponse(response) {
    return /passport2\.chaoxing\.com\/(?:login|fanyalogin)(?:[/?#]|$)/i.test(response.finalUrl || '') ||
      /<form[^>]+(?:login|passport)[^>]*>[\s\S]*?type=["']password/i.test(response.text || '');
  }

  function friendly(error) {
    if (/Extension context invalidated|disconnected port/i.test(error?.message || '')) return '扩展已更新，请重载此页面';
    return error?.message || '请求失败，请重试';
  }

  async function fetchFromSite(scope, url, options = {}) {
    const endpoint = httpsUrl(url, STU_WORK_URL, true);
    if (!endpoint) throw new Error('学习通返回了无效的入口');
    const result = await scope.run(() => chrome.runtime.sendMessage({ type: 'CX_FETCH', url: endpoint, ...options }));
    if (!result?.ok || loginResponse(result)) {
      throw new Error(loginResponse(result || {}) ? '学习通登录已失效，请重新登录' : '无法读取学习通页面，请重试');
    }
    return result;
  }

  async function openTab(session, url) {
    const endpoint = httpsUrl(url, location.href, true);
    if (session.signal.aborted) return;
    if (!endpoint) {
      notify(session, '学习通未返回可打开的链接');
      return;
    }
    try {
      const result = await chrome.runtime.sendMessage({ type: 'OPEN_TAB', url: endpoint });
      if (!result || result.ok === false) notify(session, '链接打开失败，请重试');
    } catch (error) {
      notify(session, friendly(error));
    }
  }

  function readAccount(scope, session, key, fallback) {
    return scope.run(() => session.account ? settings.spaceGet(scopedKey(key, session.account), fallback) : fallback);
  }

  async function writeAccount(scope, session, key, value) {
    if (!session.account) return;
    await scope.run(() => settings.spaceSet(scopedKey(key, session.account), value));
  }

  function savePreference(session, key, value, message) {
    if (!session.account) {
      if (message) notify(session, message + '（仅本次打开生效）');
      return;
    }
    writeAccount(requestScope(session, session.signal), session, key, value).then(() => {
      if (message) notify(session, message);
    }).catch((error) => {
      if (!session.signal.aborted) notify(session, '偏好保存失败。' + friendly(error));
    });
  }

  function visibleWorks(session, now = Date.now()) {
    const q = session.workSearch.trim().toLowerCase();
    const filtered = session.works.filter((work) => (!session.ui.onlyPending || workStatus(work) !== 'done') &&
      (!session.ui.courseFilter || courseKey(work) === session.ui.courseFilter) &&
      (!q || (work.title + ' ' + workName(session, work)).toLowerCase().includes(q)));
    if (session.ui.sortMode === 'default') return filtered;
    const direction = session.ui.sortMode === 'deadline-desc' ? -1 : 1;
    const rank = (work) => workStatus(work) === 'done' ? 2 : work.deadline.kind === 'time' && work.deadline.at > now ? 0 : 1;
    return filtered.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? direction * (a.deadline.at - b.deadline.at) : 0));
  }

  function workStatus(work) {
    if (/未提交|未交|待完成/.test(work.status)) return 'pending';
    if (/待互评|互评/.test(work.status)) return 'review';
    if (/已提交|已批阅|已完成|已评阅|已交/.test(work.status)) return 'done';
    return 'pending';
  }

  function workExpired(work, now) {
    return work.expired || work.deadline.kind === 'expired' || (work.deadline.kind === 'time' && work.deadline.at <= now);
  }

  function workName(session, work) {
    return session.courses.find((course) => courseKey(course) === courseKey(work))?.name ||
      work.course.replace(/[《》]/g, '') || '课程 ' + work.courseId;
  }

  function parseWorks(html, seenAt) {
    const doc = parseHtml(html);
    const items = [];
    for (const row of doc.querySelectorAll('li[data]')) {
      const rawUrl = httpsUrl(row.getAttribute('data'), STU_WORK_URL, true);
      if (!rawUrl) continue;
      const params = new URL(rawUrl).searchParams;
      const workId = params.get('taskrefId') || params.get('workRelationId');
      if (!workId) continue;
      const expired = /task-work-gray/.test(row.querySelector('img')?.getAttribute('src') || '');
      const remain = row.querySelector('.fr')?.textContent || '';
      items.push({
        workId, rawUrl, expired,
        title: ((row.querySelector('p[aria-hidden="true"]') || row.querySelector('p'))?.textContent || '').trim() || '未命名作业',
        course: [...row.querySelectorAll('span')].find((span) => /《.+》/.test(span.textContent))?.textContent.trim() || '',
        courseId: params.get('courseId') || '',
        clazzId: params.get('clazzId') || '',
        status: (row.querySelector('.status')?.textContent || '').trim(),
        deadline: deadlineFromList(remain, seenAt, expired),
      });
    }
    return items;
  }

  async function sourceCourses(scope) {
    const response = await fetchFromSite(scope, COURSE_LIST_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'x-requested-with': 'XMLHttpRequest',
      },
      body: 'courseType=1&courseFolderId=0&query=&pageHeader=-1&single=0&superstarClass=0&isFirefly=0&fid=',
    });
    const courses = parseCourses(response.text);
    if (!courses.length && !/没有课程|暂无(?:\S{0,5})课程|无课程|noCourse|courseList|course-list/i.test(response.text)) {
      throw new Error('暂时无法识别学习通课程列表');
    }
    return courses;
  }

  async function middlePage(session, scope, course, force) {
    const key = courseKey(course);
    if (!force && session.middle.has(key)) return session.middle.get(key);
    const url = courseCourseUrl(course);
    const received = await fetchFromSite(scope, url, { referrer: 'https://mooc2-ans.chaoxing.com/visit/interaction' });
    if (!received.text) throw new Error('课程入口为空，请重试');
    const result = { html: received.text, finalUrl: received.finalUrl || url };
    session.middle.set(key, result);
    return result;
  }

  async function workCollection(session, scope, work) {
    const key = courseKey(work);
    const course = session.courses.find((course) => courseKey(course) === key) || work;
    const page = await middlePage(session, scope, course);
    const enc = inputVal('#workEnc, input[name="workEnc"]', parseHtml(page.html)) ||
      /(?:id|name)=["']workEnc["'][^>]*value=["']([^"']+)/i.exec(page.html)?.[1];
    if (!enc) throw new Error('课程页未提供电脑版作业入口');
    return WORK_LIST_URL + buildQuery({ courseId: work.courseId, classId: work.clazzId, enc });
  }

  async function desktopWork(session, scope, work) {
    const key = courseKey(work);
    const cached = session.workLinks.get(key);
    if (cached?.has(work.workId)) return cached.get(work.workId);
    const url = await workCollection(session, scope, work);
    const result = await fetchFromSite(scope, url);
    const links = new Map();
    for (const match of result.text.matchAll(/work\/task\?([^"'\\\s]+)/g)) {
      const query = match[1].replace(/&amp;/gi, '&');
      const params = parseQuery(query);
      if (params.workId && params.answerId) {
        links.set(params.workId, 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?' + query);
      }
    }
    session.workLinks.set(key, links);
    return links.get(work.workId) || work.rawUrl;
  }

  function guessIcon(title, url) {
    const value = title + ' ' + url;
    if (/视频|video|\.mp4|幻灯|ppt/i.test(value)) return 'video';
    if (/音频|audio|\.mp3/i.test(value)) return 'audio';
    if (/图片|image|\.png|\.jpe?g/i.test(value)) return 'image';
    if (/图书|book/i.test(value)) return 'chapter';
    return 'file';
  }

  function normalizeDataUrl(path, base) {
    const url = httpsUrl(path, base, true);
    return url && url.replace(/^(https:\/\/)[^/]+(?=\/mooc2-ans\/)/, '$1mooc2-ans.chaoxing.com');
  }

  async function courseEntry(session, scope, course, force) {
    const page = await middlePage(session, scope, course, force);
    const base = new URL(page.finalUrl);
    const enc = base.searchParams.get('enc');
    const doc = parseHtml(page.html);
    const node = doc.querySelector('[dataname="zl"] [data-url], [data-url*="stu-datalist"], a[title="资料"][data-url]');
    if (node && enc) {
      const path = node.getAttribute('data-url');
      const dataUrl = normalizeDataUrl(path + (path.includes('?') ? '&' : '?') + new URLSearchParams({
        courseid: course.courseId, clazzid: course.clazzId, cpi: course.cpi || extractCpi(page.html, page.finalUrl),
        ut: 's', t: base.searchParams.get('t') || String(Date.now()), stuenc: enc,
      }).toString(), page.finalUrl);
      return { courseUrl: page.finalUrl, dataUrl };
    }
    const fallback = /["']([^"']*stu-datalist\?[^"']+)["']/i.exec(page.html)?.[1];
    return { courseUrl: page.finalUrl, dataUrl: normalizeDataUrl(fallback, page.finalUrl) };
  }

  async function fetchListing(scope, url) {
    const response = await fetchFromSite(scope, url);
    const baseUrl = response.finalUrl || url;
    const nativeList = parseStuDataList(response.text, baseUrl);
    if (nativeList.length || /dataBody|暂无资料|此文件夹为空|暂无文件/.test(response.text)) return nativeList;
    const fallback = parseDataList(response.text, baseUrl);
    if (fallback.length || /stu-datalist|coursedata/.test(response.text)) return fallback;
    throw new Error('暂时无法识别这份资料列表');
  }

  function discoveredMessages() {
    const sources = [];
    const seen = new Set();
    for (const node of document.body.querySelectorAll('[href], [dataurl]')) {
      if (node.closest('#cxr-app')) continue;
      const name = (node.getAttribute('name') || node.textContent || '').replace(/\s+/g, '');
      if (!name || name.length > 12 || !/消息|通知|留言|收件/.test(name)) continue;
      const url = httpsUrl(node.getAttribute('dataurl') || node.getAttribute('href'), location.href, true);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      sources.push({ name, url });
      if (sources.length >= 8) break;
    }
    return sources;
  }

  function mergeSources(...lists) {
    const seen = new Set();
    return lists.flat().filter((source) => {
      if (!source?.url || seen.has(source.url)) return false;
      seen.add(source.url);
      return true;
    }).slice(0, 16);
  }

  function messageItems(sources) {
    const seen = new Set();
    const items = [];
    for (const source of sources) {
      for (const item of source.items) {
        const key = item.title + '|' + item.url.split('#')[0];
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ ...item, from: source.name });
      }
    }
    return items.sort((a, b) => b.ts - a.ts);
  }


  function parseQuery(str) {
    const out = {};
    new URLSearchParams(str || '').forEach((v, k) => { out[k] = v; });
    return out;
  }

  function buildQuery(params) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v != null && v !== '') sp.set(k, String(v));
    }
    const s = sp.toString();
    return s ? '?' + s : '';
  }

  function parseHtml(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  function inputVal(sel, root) {
    const n = root.querySelector(sel);
    if (!n) return '';
    return n.value || n.getAttribute('value') || '';
  }

  function parseRemainMs(text) {
    if (!text) return null;
    const s = String(text).trim();
    if (!s) return null;
    if (/已截止|已结束|已过期|已失效|已关闭/.test(s)) return 0;
    const units = { '天': 864e5, '小时': 36e5, '时': 36e5, '分钟': 6e4, '分': 6e4, '秒': 1e3 };
    const re = /(\d+(?:\.\d+)?)\s*(天|小时|时|分钟|分|秒)/g;
    let m, total = null;
    while ((m = re.exec(s))) total = (total || 0) + parseFloat(m[1]) * units[m[2]];
    return total;
  }

  function formatRemain(ms) {
    if (ms == null) return '';
    if (ms <= 0) return '已截止';
    const totalMin = Math.floor(ms / 6e4);
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    if (days > 0) return `剩${days}天${hours}小时`;
    if (hours > 0) return `剩${hours}小时${mins}分`;
    if (mins > 0) return `剩${mins}分`;
    return '不足1分钟';
  }

  function formatAgo(ms) {
    if (!isFinite(ms) || ms < 0) return '';
    const sec = Math.round(ms / 1e3);
    if (sec < 60) return sec + ' 秒前';
    const min = Math.floor(sec / 60);
    if (min < 60) return min + ' 分钟前';
    return Math.floor(min / 60) + ' 小时前';
  }

  function timeStrToTs(s) {
    if (!s) return 0;
    const m = String(s).match(/(20\d{2})[-/.年]\s?(\d{1,2})[-/.月]\s?(\d{1,2})/);
    if (!m) return 0;
    return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  }

  function parseCourses(html) {
    const doc = parseHtml(html);
    const list = [];
    for (const card of doc.querySelectorAll('.course')) {
      const courseId = inputVal('.courseId', card);
      const clazzId = inputVal('.clazzId', card);
      if (!courseId || !clazzId) continue;
      let cpi = inputVal('.cpi', card) || inputVal('input[name="cpi"]', card);
      if (!cpi) {
        const m = /cpi=(\d+)/.exec(card.innerHTML || '');
        if (m) cpi = m[1];
      }
      const nameEl =
        card.querySelector('.course-name') ||
        card.querySelector('.coursename') ||
        card.querySelector('h3') ||
        card.querySelector('.courseInfo .title');
      const name = (nameEl && nameEl.textContent.trim()) || `课程 ${courseId}`;
      const img = card.querySelector('img');
      list.push({
        courseId, clazzId, cpi, name,
        img: img ? img.getAttribute('src') || '' : '',
      });
    }
    return list;
  }

  function extractCpi(html, finalUrl) {
    let m = /id="cpi"[^>]*value="(\d+)"/i.exec(html);
    if (m) return m[1];
    try {
      m = /cpi[=/](\d{6,})/.exec(finalUrl || '');
      if (m) return m[1];
    } catch (e) { /* 忽略 */ }
    return '';
  }

  function splitToOpenArgs(s) {
    const out = [];
    let cur = '', inQ = false;
    for (const ch of s) {
      if (ch === "'") { inQ = !inQ; continue; }
      if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    if (cur.trim() !== '') out.push(cur.trim());
    return out;
  }

  function parseStuDataList(html, baseUrl) {
    const doc = parseHtml(html);
    const ctx = {};
    for (const id of ['courseid', 'classId', 'cpi', 'ut', 'from', 'microTopicId']) {
      const el = doc.getElementById(id);
      ctx[id] = el ? (el.value || el.getAttribute('value') || '') : '';
    }
    const host = 'https://mooc2-ans.chaoxing.com';
    const items = [];
    for (const row of doc.querySelectorAll('ul.dataBody_td')) {
      const rowType = row.getAttribute('type') || '';
      const dt = row.querySelector('.dataBody_name_stu dt, dt');
      const title = dt ? dt.textContent.trim() : '';
      if (!title) continue;
      const timeEl = row.querySelector('.dataBody_time_stu');
      const time = timeEl ? timeEl.textContent.trim() : '';
      const item = { title, time, icon: 'file', kind: 'file', url: '' };
      if (rowType === 'tch-courseware' || /toCourseware\s*\(/.test(row.innerHTML)) {
        item.kind = 'courseware';
        item.icon = 'video';
        item.url = 'https://mobilelearn.chaoxing.com/page/ppt/studentCourseware/studentCoursewareList' +
          '?courseId=' + ctx.courseid + '&classId=' + ctx.classId;
        items.push(item);
        continue;
      }
      const oc = [...row.querySelectorAll('[onclick]')]
        .map((n) => n.getAttribute('onclick'))
        .find((o) => /toOpen\s*\(/.test(o)) || '';
      const m = /toOpen\s*\(([\s\S]*)\)/.exec(oc);
      if (!m) continue;
      const a = splitToOpenArgs(m[1]);
      const [dataName, dataType, dataId, loadurl, objectId, url, flag, source, classId, enc, videoType, t, bookEnc] = a;
      let name = dataName || '';
      try { name = decodeURIComponent(name); } catch {}
      item.type = dataType || '';
      item.dataId = dataId || '';
      if (dataType === 'afolder') {
        item.kind = 'folder';
        item.icon = 'data';
        item.childUrl = host + '/mooc2-ans/coursedata/stu-datalist?courseid=' + ctx.courseid +
          '&dataName=' + encodeURIComponent(name) + '&dataId=' + dataId + '&type=1&parent=&flag=0' +
          '&clazzid=' + ctx.classId + '&enc=' + enc + '&ut=' + (ctx.ut || 's') + '&cpi=' + ctx.cpi +
          '&t=' + (t || Date.now()) + '&microTopicId=' + (ctx.microTopicId || '0');
      } else if (dataType === 'video' || dataType === 'svideo') {
        item.icon = 'video';
        item.url = 'https://mooc1.chaoxing.com/video/play?courseId=' + ctx.courseid +
          '&ztId=' + objectId + '&ztTitle=' + encodeURIComponent(name) + '&videoId=' + dataId;
      } else if (dataType === 'book') {
        item.icon = 'chapter';
        item.url = host + '/mooc2-ans/book/read?ssid=' + objectId + '&courseId=' + ctx.courseid +
          '&classId=' + ctx.classId + '&enc=' + bookEnc;
      } else if (['url', 'zt_chapter', 'swift_course', 'topic', 'periodical', 'note'].includes(dataType)) {
        item.url = url || '';
      } else {
        // doc/ppt/pdf/zip/图片等：点击时经 get-preview-url 取带签名的真实预览地址
        item.previewApi = host + '/mooc2-ans/coursedata/get-preview-url?dataId=' + dataId +
          '&cpi=' + ctx.cpi + '&clazzid=' + ctx.classId + '&ut=' + (ctx.ut || 's') + '&courseid=' + ctx.courseid;
        item.fallbackUrl = host + '/mooc2-ans/coursedata/preview-coursedata?dataId=' + dataId +
          '&courseId=' + ctx.courseid + '&classId=' + ctx.classId + '&ut=' + (ctx.ut || 's') + '&cpi=' + ctx.cpi;
      }
      if (item.url) {
        try { item.url = new URL(item.url, baseUrl).href; } catch (e) { /* 保持原样 */ }
      }
      items.push(item);
    }
    return items;
  }

  function parseDataList(html, baseUrl) {
    const doc = parseHtml(html);
    const items = [];
    const seen = new Set();
    const scan = (anchors) => {
      for (const a of anchors) {
        const href = a.getAttribute('href') || '';
        if (!href || href.startsWith('javascript') || href === '#') continue;
        const title = (a.textContent || '').replace(/\s+/g, ' ').trim();
        if (!title || title.length < 2 || title.length > 120) continue;
        if (/^(返回|首页|登录|退出|更多|关闭|确定|取消|上一页|下一页)$/.test(title)) continue;
        let abs;
        try { abs = new URL(href, baseUrl).href; } catch (e) { continue; }
        if (!httpsUrl(abs, baseUrl, true)) continue;
        const box = a.closest('li,dd,tr') || a;
        const timeM = (box.textContent || '').match(/20\d{2}[-/.年]\s?\d{1,2}[-/.月]\s?\d{1,2}/);
        const norm = abs.split('#')[0];
        const dedupeKey = title + '|' + norm;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        items.push({
          title,
          url: abs,
          time: timeM ? timeM[0] : '',
          ts: timeStrToTs(timeM ? timeM[0] : ''),
          icon: guessIcon(title, abs),
        });
      }
    };
    // H5 列表页多为 li 结构，优先扫 li 里的链接，避免抓到页面导航
    scan([...doc.querySelectorAll('li a[href]')]);
    if (!items.length) scan([...doc.querySelectorAll('dd a[href], td a[href], .item a[href]')]);
    if (!items.length) scan([...doc.querySelectorAll('a[href]')]);
    items.sort((a, b) => b.ts - a.ts);
    return items.slice(0, 300);
  }

  function defaultMsgSources() {
    const h = location.origin;
    return [
      { name: '空间通知', url: h + '/base/tNotice' },
      { name: '消息中心', url: h + '/message/list' },
      { name: '收件箱', url: h + '/base/tMsg' },
    ];
  }

  function parseGenericMessages(html, baseUrl) {
    const doc = parseHtml(html);
    const items = [];
    const seen = new Set();
    for (const a of doc.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href') || '';
      if (!href || href.startsWith('javascript') || href === '#') continue;
      const title = (a.textContent || '').replace(/\s+/g, ' ').trim();
      if (!title || title.length < 4 || title.length > 120) continue;
      if (/^(返回|首页|登录|退出|更多|关闭|查看更多|加载更多)$/.test(title)) continue;
      let abs;
      try { abs = new URL(href, baseUrl).href; } catch (e) { continue; }
      if (!httpsUrl(abs, baseUrl, true)) continue;
      const box = a.closest('li,dd,tr') || a;
      const timeM = (box.textContent || '').match(/20\d{2}[-/.年]\s?\d{1,2}[-/.月]\s?\d{1,2}/);
      const norm = abs.split('#')[0];
      const dedupeKey = title + '|' + norm;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      items.push({
        title, url: abs,
        time: timeM ? timeM[0] : '',
        ts: timeStrToTs(timeM ? timeM[0] : ''),
      });
    }
    items.sort((a, b) => b.ts - a.ts);
    return items.slice(0, 200);
  }

  function courseCourseUrl(course) {
    return MIDDLE_URL + buildQuery({
      courseid: course.courseId, clazzid: course.clazzId, cpi: course.cpi,
      ismooc2: '1', v: '2',
    });
  }


  const APP_TITLE = '学习通 · 学习工作台';
  const preferenceKeys = [KEYS.ui, KEYS.order, KEYS.hidden, KEYS.chapters];
  let current = null;
  let enabled = false;
  let domObserver = null;
  let titleObserver = null;
  let syncFrame = 0;
  let settingsWatch;

  function detectProfile() {
    const body = document.body;
    const avatar = [...body.querySelectorAll('img.head-img, img.icon-head, img[class*="avatar"], img[src*="photo.chaoxing.com"]')];
    const explicitIds = [...body.querySelectorAll('#uid, #puid, #userId, #userUid, input[name="uid" i], input[name="puid" i], input[name="userId" i], .user[data-uid], .user[data-puid], .user-info[data-uid], [data-current-uid]')]
      .map((node) => node.value || node.getAttribute('value') || node.dataset.uid || node.dataset.puid ||
        node.dataset.currentUid || node.textContent.trim())
      .filter((value) => /^\d{1,24}$/.test(value));
    const avatars = avatar.map((node) => httpsUrl(node.getAttribute('src'), location.href, true)).filter(Boolean);
    const photoIds = avatars.map((url) => /^https:\/\/photo\.chaoxing\.com\/p\/(\d{1,24})(?:[_./?]|$)/i.exec(url)?.[1]).filter(Boolean);
    const ids = [...new Set([...explicitIds, ...photoIds])];
    const name = body.querySelector('.user-name, #username, .username, li.user h3, [class*="nickname"]');
    if (ids.length !== 1) return { account: '', name: '', avatar: '' };
    return {
      account: accountKey(location.hostname, ids[0]),
      name: (name?.getAttribute('title') || name?.textContent || '').trim().slice(0, 40),
      avatar: avatars[0] || '',
    };
  }

  function replaceSession(profile) {
    const oldTab = current?.tab;
    const previousFocus = current?.previousFocus;
    stopSession(false);
    const controller = new AbortController();
    const session = {
      controller, signal: controller.signal, account: profile.account, profile,
      previousTitle: document.title, previousFocus: previousFocus?.isConnected ? previousFocus : document.activeElement, tab: oldTab || 'work',
      ui: oldPreference(KEYS.ui, {}), order: [], hidden: new Set(), chapters: [],
      prefsLoaded: false, hadUiPreference: false, changedUiFilters: false, works: [], worksLoaded: false, worksTs: 0, workSearch: '', workLinks: new Map(),
      courses: [], coursesLoaded: false, courseSearch: '', middle: new Map(), files: new Map(),
      manage: false, hiddenOpen: false, picker: false, chapterSearch: '', folder: null, folders: [],
      messages: null, messageSource: '', messageLinks: [], scroll: new Map(), nav: new Map(),
      status: {}, dragging: '', request: null, fileRequest: null,
    };
    current = session;
    if (!session.account) {
      mount(session);
      return;
    }
    loadPreferences(session);
  }

  async function loadPreferences(session) {
    const scope = requestScope(session, session.signal);
    try {
      const prefs = await Promise.all(preferenceKeys.map((key) => readAccount(scope, session, key, null)));
      scope.assert();
      const savedUi = oldPreference(KEYS.ui, prefs[0]);
      session.hadUiPreference = !!savedUi;
      session.ui = savedUi || session.ui;
      session.tab = session.ui.tab;
      session.order = oldPreference(KEYS.order, prefs[1]) || [];
      session.hidden = new Set(oldPreference(KEYS.hidden, prefs[2]) || []);
      session.chapters = oldPreference(KEYS.chapters, prefs[3]) || [];
      session.prefsLoaded = true;
    } catch (error) {
      if (!scope.valid()) return;
      session.preferenceError = '未能读取此账号的本地偏好。' + friendly(error);
    }
    if (!scope.valid()) return;
    mount(session);
    if (!session.app) return;
    syncAccountDetails(session);
  }

  function stopSession(restoreFocus = true) {
    const session = current;
    if (!session) return;
    current = null;
    session.controller.abort();
    session.request?.abort();
    session.fileRequest?.abort();
    clearTimeout(session.noticeTimer);
    clearInterval(session.clock);
    session.app?.remove();
    document.documentElement.classList.remove('cxr-takeover');
    if (document.title === APP_TITLE) document.title = session.previousTitle;
    if (restoreFocus && session.previousFocus?.isConnected && document.activeElement !== session.previousFocus) {
      session.previousFocus.focus({ preventScroll: true });
    }
  }

  function updateIdentity(session) {
    if (!session.identity) return;
    const profile = session.profile;
    const initial = [...profile.name][0];
    const placeholder = () => initial ? el('span', { text: initial }) : icon('user');
    const avatar = profile.avatar ? el('img', { src: profile.avatar, alt: '', referrerpolicy: 'no-referrer' }) : placeholder();
    if (profile.avatar) avatar.addEventListener('error', () => avatar.replaceWith(placeholder()), { once: true });
    session.identity.avatar.replaceChildren(avatar);
    if (profile.avatar && avatar.complete && !avatar.naturalWidth) avatar.replaceWith(placeholder());
    session.identity.name.textContent = profile.name || (profile.account ? '学习通账号' : '临时会话');
    session.identity.status.textContent = profile.account ? '个人空间' : '偏好仅本次保留';
  }

  function syncAccountDetails(session) {
    if (!session.account || session.signal.aborted) return;
    const scope = requestScope(session, session.signal);
    const profile = { name: session.profile.name, avatar: session.profile.avatar };
    const signature = JSON.stringify(profile);
    if (signature !== session.savedProfile && (profile.name || profile.avatar)) {
      session.savedProfile = signature;
      writeAccount(scope, session, KEYS.profile, profile).catch(() => { session.savedProfile = ''; });
    }
    const links = discoveredMessages();
    if (!links.length) return;
    const linkSignature = JSON.stringify(links);
    if (linkSignature === session.savedLinks) return;
    session.savedLinks = linkSignature;
    readAccount(scope, session, KEYS.links, [])
      .then((previous) => {
        const merged = mergeSources(links, Array.isArray(previous) ? previous : []);
        session.messageLinks = merged;
        return writeAccount(scope, session, KEYS.links, merged);
      })
      .catch(() => { session.savedLinks = ''; });
  }

  function syncSpace() {
    syncFrame = 0;
    if (!enabled || !document.body || !supportedSpace(location) ||
        new URL(location.href).searchParams.get('cxrevamp') === 'off') {
      stopSession();
      return;
    }
    if (current?.app && !current.app.isConnected) {
      const profile = detectProfile();
      replaceSession(profile);
      return;
    }
    const profile = detectProfile();
    if (!current || current.account !== profile.account) {
      replaceSession(profile);
      return;
    }
    if (current.profile.name !== profile.name || current.profile.avatar !== profile.avatar) {
      current.profile = profile;
      updateIdentity(current);
    }
    if (current.app) syncAccountDetails(current);
  }

  function scheduleSync() {
    if (!syncFrame && enabled) syncFrame = requestAnimationFrame(syncSpace);
  }

  function setEnabled(active) {
    if (enabled === active) return;
    enabled = active;
    if (active) {
      domObserver = new MutationObserver((mutations) => {
        if (mutations.some((mutation) => {
          const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
          if (target?.closest('#cxr-app, head')) return false;
          return target === document.documentElement || !!target?.closest('body');
        })) scheduleSync();
      });
      domObserver.observe(document.documentElement, {
        subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['id', 'class', 'src', 'value', 'title', 'data-uid', 'data-puid', 'data-current-uid', 'href', 'dataurl', 'name'],
      });
      titleObserver = new MutationObserver(() => {
        if (!current?.app?.isConnected || document.title === APP_TITLE) return;
        current.previousTitle = document.title;
        document.title = APP_TITLE;
      });
      if (document.head) titleObserver.observe(document.head, { subtree: true, childList: true, characterData: true });
      window.addEventListener('popstate', scheduleSync);
      syncSpace();
      return;
    }
    domObserver?.disconnect();
    titleObserver?.disconnect();
    window.removeEventListener('popstate', scheduleSync);
    if (syncFrame) cancelAnimationFrame(syncFrame);
    syncFrame = 0;
    stopSession();
  }

  function mount(session) {
    try {
      const workbench = el('div', { id: 'cxr-app' });
      session.app = workbench;
      const brand = el('div', { class: 'cxr-brand' }, [
        el('div', { class: 'cxr-brand-icon' }, [icon('logo')]),
        el('div', { class: 'cxr-brand-text' }, [
          el('span', { class: 'cxr-brand-name', text: '学习通' }),
          el('span', { class: 'cxr-brand-sub', text: '学习工作台' }),
        ]),
      ]);
      session.identity = {
        avatar: el('span', { class: 'cxr-avatar' }),
        name: el('strong'),
        status: el('span', { class: 'cxr-identity-status' }),
      };
      updateIdentity(session);
      const original = new URL(location.href);
      original.searchParams.set('cxrevamp', 'off');
      const header = el('header', { class: 'cxr-header' }, [
        el('span', { class: 'cxr-header-location' }, [icon('logo'), el('span', { text: '个人空间' })]),
        el('div', { class: 'cxr-identity' }, [session.identity.avatar, el('div', {}, [session.identity.name, session.identity.status])]),
        button('查看原版', () => openTab(session, original.href), { glyph: 'external' }),
      ]);
      const nav = el('nav', { class: 'cxr-nav', 'aria-label': '空间功能' });
      for (const [tab, label] of Object.entries(TABS)) {
        const badge = el('span', { class: 'cxr-badge', 'aria-hidden': 'true', hidden: '' });
        const item = el('button', {
          type: 'button', class: 'cxr-nav-item', 'data-tab': tab, onclick: () => changeTab(session, tab),
        }, [icon(tab), el('span', { text: label }), badge]);
        session.nav.set(tab, { item, badge });
        nav.append(item);
      }
      const sidebar = el('aside', { class: 'cxr-sidebar' }, [
        nav,
        el('div', { class: 'cxr-side-footer' }, [
          button('学习通登录', () => openTab(session, LOGIN_PAGE_URL), { type: 'quiet', glyph: 'external' }),
        ]),
      ]);
      session.main = el('main', { id: 'cxr-main', class: 'cxr-main', tabindex: '-1' });
      session.page = el('div', { class: 'cxr-page' });
      session.main.append(session.page);
      session.live = el('div', { class: 'cxr-notices', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
      const skip = el('a', { href: '#cxr-main', class: 'cxr-skip', text: '跳转到主内容', onclick: (event) => {
        event.preventDefault();
        session.main.focus();
      } });
      workbench.append(skip, brand, header, sidebar, session.main, session.live);
      workbench.addEventListener('keydown', (event) => {
        if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.target.closest('input, select, textarea, [contenteditable]')) return;
        const search = session.page.querySelector('input[type="search"]');
        if (search) {
          event.preventDefault();
          search.focus();
        }
      });
      render(session);
      document.documentElement.append(workbench);
      document.title = APP_TITLE;
      document.documentElement.classList.add('cxr-takeover');
      if (session.previousFocus && session.previousFocus !== document.body) {
        session.nav.get(session.tab)?.item.focus({ preventScroll: true });
      }
      session.clock = setInterval(() => tickWork(session), 1000);
      startPage(session);
    } catch {
      if (current === session) stopSession();
    }
  }

  function notify(session, text) {
    if (session.signal.aborted || !session.live) return;
    clearTimeout(session.noticeTimer);
    session.live.replaceChildren(el('div', { class: 'cxr-toast', text }));
    session.noticeTimer = setTimeout(() => session.live.replaceChildren(), 5000);
  }

  function updateNavigation(session) {
    const pending = session.works.filter((work) => workStatus(work) !== 'done' && !workExpired(work, Date.now())).length;
    const counts = {
      work: pending, data: session.courses.filter((course) => !session.hidden.has(courseKey(course))).length,
      chapter: session.chapters.length, msg: messageItems(session.messages?.sources || []).length,
    };
    for (const [tab, { item, badge }] of session.nav) {
      item.classList.toggle('cxr-active', tab === session.tab);
      if (tab === session.tab) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
      badge.hidden = !counts[tab];
      badge.textContent = counts[tab] > 99 ? '99+' : counts[tab] || '';
    }
  }

  function locationKey(session) {
    return session.tab === 'data' && session.folder ? 'data:' + courseKey(session.folder) + ':' + (session.folders.at(-1)?.url || '') : session.tab;
  }

  function keepScroll(session) {
    session.scroll.set(locationKey(session), session.main.scrollTop);
  }

  function repaint(session, region, draw, scroll = session.main.scrollTop) {
    const focus = document.activeElement;
    const focused = region.contains(focus) && focus !== region;
    const key = focused ? focus.dataset.focus : '';
    const start = focused ? focus.selectionStart : null;
    const end = focused ? focus.selectionEnd : null;
    region.replaceChildren();
    draw(region);
    session.main.scrollTop = scroll;
    if (key) {
      const replacement = [...region.querySelectorAll('[data-focus]')].find((node) => node.dataset.focus === key);
      if (replacement && !replacement.disabled) {
        replacement.focus({ preventScroll: true });
        if (typeof start === 'number') replacement.setSelectionRange(start, end);
      }
    }
  }

  function render(session, scroll) {
    if (session.signal.aborted || !session.page) return;
    updateNavigation(session);
    repaint(session, session.page, (page) => {
      if (session.tab === 'work') renderWorks(session, page);
      else if (session.tab === 'data') renderData(session, page);
      else if (session.tab === 'chapter') renderChapters(session, page);
      else if (session.tab === 'msg') renderMessages(session, page);
      else renderSettings(session, page);
    }, scroll);
  }

  function changeTab(session, tab) {
    if (tab === session.tab) {
      if (tab === 'data' && session.folder) navigateFolder(session, null, []);
      return;
    }
    keepScroll(session);
    session.request?.abort();
    session.fileRequest?.abort();
    session.status = {};
    session.tab = tab;
    session.ui.tab = tab;
    savePreference(session, KEYS.ui, { ...session.ui });
    render(session, session.scroll.get(locationKey(session)) || 0);
    startPage(session);
  }

  function startPage(session) {
    if (session.tab === 'work') reloadWorks(session);
    else if (session.tab === 'data' && session.folder) reloadFolder(session);
    else if (session.tab === 'data' || session.tab === 'chapter') reloadCourses(session);
    else if (session.tab === 'msg') reloadMessages(session);
  }

  function pageRequest(session) {
    session.request?.abort();
    session.request = new AbortController();
    return requestScope(session, session.request.signal);
  }

  async function reloadWorks(session, force = false) {
    if (session.tab !== 'work') return;
    if (!force && session.worksLoaded && fresh({ ts: session.worksTs }, WORK_TTL)) return;
    const scope = pageRequest(session);
    session.status = { loading: true };
    render(session);
    try {
      const cached = force ? null : await readAccount(scope, session, KEYS.works, null).catch(() => null);
      scope.assert();
      let snapshot = cached;
      if (!fresh(cached, WORK_TTL) || !Array.isArray(cached?.items) || cached.items.some((item) => !item.deadline)) {
        const response = await fetchFromSite(scope, STU_WORK_URL, { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
        const ts = Date.now();
        const items = parseWorks(response.text, ts);
        if (!items.length && !/暂无作业|没有作业|无作业|stu-work|task-work|workList|作业列表/i.test(response.text)) {
          throw new Error('暂时无法识别学习通作业列表');
        }
        snapshot = { ts, items };
        scope.assert();
        writeAccount(scope, session, KEYS.works, snapshot).catch(() => {});
      }
      const detail = await readAccount(scope, session, KEYS.deadlines, {}).catch(() => ({}));
      scope.assert();
      const deadlines = detail && typeof detail === 'object' ? detail : {};
      session.works = snapshot.items.map((work) => {
        const cachedExact = deadlines[deadlineKey(work)];
        return exactCompatible(work.deadline, cachedExact) ? { ...work, deadline: cachedExact.value } : work;
      });
      session.worksTs = snapshot.ts;
      session.worksLoaded = true;
      session.status = {};
      render(session);
      enrichDeadlines(session, scope, deadlines).catch(() => {});
      if (force || !session.coursesLoaded) {
        sourceCourses(scope).then((courses) => {
          scope.assert();
          session.courses = courses;
          session.coursesLoaded = true;
          render(session);
        }).catch(() => {});
      }
    } catch (error) {
      if (!scope.valid()) return;
      session.status = { error: friendly(error) };
      render(session);
    }
  }

  async function enrichDeadlines(session, scope, old) {
    const now = Date.now();
    const exact = Object.fromEntries(Object.entries(old).filter(([, value]) => fresh(value, DETAIL_TTL, now)));
    const candidates = session.works.filter((work) => workStatus(work) !== 'done' &&
      (work.deadline.kind === 'unknown' || work.deadline.approximate) &&
      !exactCompatible(work.deadline, exact[deadlineKey(work)], now));
    for (const work of candidates.slice(0, 8)) {
      try {
        const response = await fetchFromSite(scope, work.rawUrl, { headers: { accept: 'text/html,*/*;q=0.8' } });
        const text = parseHtml(response.text).body.textContent;
        const field = /截止时间\s*[：:]/.exec(text);
        if (!field) continue;
        const value = parseDeadline(text.slice(field.index, field.index + 90), {
          now: Date.now(), estimate: work.deadline.at, expired: work.expired,
        });
        if (value.kind !== 'time' && value.kind !== 'none') continue;
        scope.assert();
        exact[deadlineKey(work)] = { ts: Date.now(), hint: work.deadline.kind, value };
        work.deadline = value;
        drawWorkResults(session);
      } catch (error) {
        if (!scope.valid()) return;
      }
    }
    await writeAccount(scope, session, KEYS.deadlines, exact);
  }

  async function reloadCourses(session, force = false) {
    if (!force && session.coursesLoaded) return;
    const scope = pageRequest(session);
    session.status = { loading: true };
    render(session);
    try {
      session.courses = await sourceCourses(scope);
      scope.assert();
      session.coursesLoaded = true;
      session.status = {};
    } catch (error) {
      if (!scope.valid()) return;
      session.status = { error: friendly(error) };
    }
    if (scope.valid()) render(session);
  }

  function navigateFolder(session, course, folders) {
    keepScroll(session);
    session.request?.abort();
    session.fileRequest?.abort();
    session.folder = course;
    session.folders = folders;
    session.status = {};
    render(session, session.scroll.get(locationKey(session)) || 0);
    if (course) reloadFolder(session);
    else reloadCourses(session);
  }

  async function reloadFolder(session, force = false) {
    if (session.tab !== 'data' || !session.folder) return;
    const course = session.folder;
    const folder = session.folders.at(-1);
    const key = locationKey(session);
    if (!force && session.files.has(key)) return;
    const scope = pageRequest(session);
    session.status = { loading: true };
    render(session);
    try {
      const entry = folder ? { dataUrl: folder.url, courseUrl: courseCourseUrl(course) } : await courseEntry(session, scope, course, force);
      if (!entry.dataUrl) throw new Error('此课程未提供资料入口');
      const items = await fetchListing(scope, entry.dataUrl);
      scope.assert();
      session.files.set(key, { ...entry, items });
      session.status = {};
    } catch (error) {
      if (!scope.valid()) return;
      session.status = { error: friendly(error) };
    }
    if (scope.valid()) render(session);
  }

  async function reloadMessages(session, force = false) {
    if (session.tab !== 'msg') return;
    if (!force && fresh(session.messages, MESSAGE_TTL)) return;
    const scope = pageRequest(session);
    session.status = { loading: true };
    render(session);
    try {
      const cached = force ? null : await readAccount(scope, session, KEYS.messages, null).catch(() => null);
      scope.assert();
      if (fresh(cached, MESSAGE_TTL) && Array.isArray(cached.sources)) {
        session.messages = cached;
      } else {
        const links = await readAccount(scope, session, KEYS.links, []).catch(() => []);
        scope.assert();
        const sources = mergeSources(discoveredMessages(), Array.isArray(links) ? links : [], defaultMsgSources());
        session.messageLinks = sources;
        const outcomes = await Promise.allSettled(sources.map(async (source) => {
          const response = await fetchFromSite(scope, source.url);
          const url = response.finalUrl || source.url;
          const items = parseGenericMessages(response.text, url);
          return { ...source, items };
        }));
        scope.assert();
        const available = outcomes.filter((outcome) => outcome.status === 'fulfilled').map((outcome) => outcome.value);
        if (!available.length) throw new Error('消息入口暂时无法访问');
        session.messages = { ts: Date.now(), sources: available, failed: sources.length - available.length };
        writeAccount(scope, session, KEYS.messages, session.messages).catch(() => {});
      }
      if (!session.messages.sources.some((source) => source.url === session.messageSource)) session.messageSource = '';
      session.status = {};
    } catch (error) {
      if (!scope.valid()) return;
      session.status = { error: friendly(error) };
    }
    if (scope.valid()) render(session);
  }



  function pageHeading(page, title, description, actions = []) {
    page.append(el('div', { class: 'cxr-page-head' }, [
      el('div', {}, [
        el('h1', { class: 'cxr-page-title', text: title }),
        description && el('p', { class: 'cxr-page-description', text: description }),
      ]),
      actions.length && el('div', { class: 'cxr-actions' }, actions),
    ]));
  }

  function feedback(glyph, title, detail, actions = []) {
    return el('div', { class: 'cxr-empty' }, [
      el('span', { class: 'cxr-empty-icon' }, [icon(glyph)]),
      el('strong', { text: title }),
      detail && el('span', { text: detail }),
      actions.length && el('div', { class: 'cxr-actions' }, actions),
    ]);
  }

  function errorBox(message, retry) {
    return el('div', { class: 'cxr-error', role: 'status' }, [
      icon('warning'), el('span', { text: message }),
      retry && button('重试', retry, { type: 'quiet', glyph: 'refresh', key: 'retry' }),
    ]);
  }

  function loading(text) {
    return el('div', { class: 'cxr-loading', role: 'status' }, [
      el('span', { class: 'cxr-spinner', 'aria-hidden': 'true' }),
      el('span', { text }),
    ]);
  }

  function renderStatus(session, page, retry) {
    if (session.preferenceError) page.append(errorBox(session.preferenceError));
    if (session.status.error) page.append(errorBox(session.status.error, retry));
  }

  function search(label, value, key, change) {
    return el('label', { class: 'cxr-searchbox' }, [
      icon('search'),
      el('input', {
        class: 'cxr-search', type: 'search', placeholder: label, 'aria-label': label,
        value, 'data-focus': key, oninput: (event) => change(event.target.value),
      }),
      el('kbd', { text: '/', 'aria-hidden': 'true' }),
    ]);
  }

  function select(label, options, currentValue, key, change) {
    const node = el('select', {
      'aria-label': label, 'data-focus': key, onchange: (event) => change(event.target.value),
    }, options.map(([value, text]) => el('option', { value, text })));
    node.value = currentValue;
    return node;
  }

  function linkRow(title, glyph, description, trailing, action, key) {
    return el('button', {
      type: 'button', class: 'cxr-row cxr-link-row', onclick: action, 'data-focus': key,
    }, [
      el('span', { class: 'cxr-row-icon' }, [icon(glyph)]),
      el('span', { class: 'cxr-row-heading' }, [
        el('strong', { class: 'cxr-row-title', text: title }),
        description && el('span', { class: 'cxr-row-subtitle', text: description }),
      ]),
      ...trailing.filter(Boolean),
      el('span', { class: 'cxr-row-next' }, [icon('right')]),
    ]);
  }

  function listFrame(children) {
    return el('div', { class: 'cxr-list' }, children);
  }

  function metaLine(page, count, extra = '') {
    page.append(el('p', { class: 'cxr-meta', text: extra ? count + ' · ' + extra : count }));
  }

  function tag(text, type = '') {
    return el('span', { class: 'cxr-tag' + (type ? ' cxr-tag-' + type : ''), text });
  }

  function renderWorks(session, page) {
    pageHeading(page, '作业', '按课程和截止时间查看作业进度。', [
      button(session.status.loading ? '正在刷新' : '刷新作业', () => reloadWorks(session, true), {
        type: 'primary', glyph: 'refresh', key: 'work-refresh',
      }),
    ]);
    const available = new Map(session.works.map((work) => [courseKey(work), workName(session, work)]));
    if (session.ui.courseFilter && !available.has(session.ui.courseFilter)) {
      available.set(session.ui.courseFilter, '上次选择的课程');
    }
    const courseOptions = [['', '全部课程'], ...available];
    function filter(key, value) {
      session.ui[key] = value;
      session.changedUiFilters = true;
      savePreference(session, KEYS.ui, { ...session.ui });
      drawWorkResults(session);
    }
    session.metrics = el('div', { class: 'cxr-metrics' });
    page.append(session.metrics);
    page.append(el('div', { class: 'cxr-toolbar' }, [
      search('搜索作业或课程', session.workSearch, 'work-search', (value) => {
        session.workSearch = value;
        drawWorkResults(session);
      }),
      select('筛选课程', courseOptions, session.ui.courseFilter, 'work-course', (v) => filter('courseFilter', v)),
      select('排序方式', Object.entries(SORT), session.ui.sortMode, 'work-sort', (v) => filter('sortMode', v)),
      el('label', { class: 'cxr-filter' }, [
        el('input', {
          type: 'checkbox', checked: session.ui.onlyPending ? '' : null, 'data-focus': 'work-pending',
          onchange: (event) => filter('onlyPending', event.target.checked),
        }),
        el('span', { text: '仅看未完成' }),
      ]),
    ]));
    renderStatus(session, page, () => reloadWorks(session, true));
    session.results = el('div', { class: 'cxr-results' });
    page.append(session.results);
    drawWorkResults(session);
  }

  function drawWorkMetrics(session, now) {
    if (!session.metrics) return;
    if (!session.worksLoaded) {
      session.metrics.hidden = true;
      return;
    }
    session.metrics.hidden = false;
    const active = session.works.filter((work) => workStatus(work) !== 'done' && !workExpired(work, now));
    const soon = active.filter((work) => work.deadline.kind === 'time' && work.deadline.at - now <= 3 * DAY).length;
    const complete = session.works.filter((work) => workStatus(work) === 'done').length;
    const stamp = active.length + ':' + soon + ':' + complete;
    if (session.metrics.dataset.stamp === stamp) return;
    session.metrics.dataset.stamp = stamp;
    session.metrics.replaceChildren(...[
      ['待完成', active.length, 'work', 'indigo'],
      ['3 天内截止', soon, 'clock', 'amber'],
      ['已完成', complete, 'check', 'teal'],
    ].map(([label, value, glyph, tone]) => el('div', { class: 'cxr-metric cxr-metric-' + tone }, [
      el('span', { class: 'cxr-metric-icon' }, [icon(glyph)]),
      el('div', {}, [el('span', { text: label }), el('strong', { text: String(value) })]),
    ])));
  }

  function workTiming(work, now) {
    const deadline = work.deadline;
    if (deadline.kind === 'time') {
      const remaining = deadline.at - now;
      const full = intlDate.format(deadline.at);
      const date = full.startsWith(intlDate.format(now).slice(0, 4)) ? full.slice(5) : full;
      return {
        time: workExpired(work, now) ? '已截止' : formatRemain(remaining),
        meta: (deadline.approximate ? '约 ' : '') + date + ' 截止',
        tone: workStatus(work) !== 'done' && !workExpired(work, now) && remaining <= 3 * DAY ? 'cxr-urgent' : '',
      };
    }
    const time = deadline.kind === 'none' ? '无截止时间' : deadline.kind === 'expired' ? '已截止' : '截止时间待确认';
    return { time, meta: '', tone: '' };
  }

  function tickWork(session) {
    if (session.signal.aborted || session.tab !== 'work' || !session.worksLoaded) return;
    const now = Date.now();
    const parts = session.works.map((work) => workTiming(work, now));
    const clockKey = parts.map((part) => part.time + part.tone).join('|');
    if (session.clockKey === clockKey) return;
    drawWorkResults(session);
  }

  function workRow(session, work, group) {
    const now = Date.now();
    const timing = workTiming(work, now);
    const state = workStatus(work);
    const expired = workExpired(work, now);
    const name = group ? '' : workName(session, work);
    const progress = expired && state !== 'done' ? '已过期' : work.status || (state === 'done' ? '已完成' : '待完成');
    return linkRow(work.title, 'work', name, [
      el('span', { class: 'cxr-deadline ' + timing.tone }, [
        el('strong', { text: timing.time }),
        timing.meta && el('span', { text: timing.meta }),
      ]),
      tag(progress, state === 'done' ? 'ok' : expired ? '' : 'active'),
    ], () => activateWork(session, work), 'work-' + deadlineKey(work));
  }

  function drawWorkResults(session) {
    if (!session.results || session.signal.aborted || session.tab !== 'work') return;
    const now = Date.now();
    session.clockKey = session.works.map((work) => {
      const timing = workTiming(work, now);
      return timing.time + timing.tone;
    }).join('|');
    drawWorkMetrics(session, now);
    updateNavigation(session);
    repaint(session, session.results, (area) => {
      if (!session.worksLoaded) {
        if (session.status.loading) area.append(loading('正在汇总各课程作业'));
        return;
      }
      const results = visibleWorks(session, now);
      if (!results.length) {
        area.append(feedback('work', session.works.length ? '没有匹配的作业' : '暂无作业',
          session.works.length ? '调整课程、状态或搜索条件。' : '新作业发布后会出现在这里。'));
        return;
      }
      if (session.ui.sortMode === 'default') {
        const groups = new Map();
        for (const work of results) {
          const key = courseKey(work);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(work);
        }
        const order = new Map(session.order.map((key, index) => [key, index]));
        const sorted = [...groups].sort(([a], [b]) => {
          const rank = (key) => session.hidden.has(key) ? Number.MAX_SAFE_INTEGER : order.get(key) ?? session.order.length;
          return rank(a) - rank(b);
        });
        for (const [key, works] of sorted) {
          const first = works[0];
          area.append(listFrame([
            el('div', { class: 'cxr-list-head' }, [
              el('strong', { text: workName(session, first) }),
              el('span', { class: 'cxr-count', text: works.length + ' 项' }),
              button('课程作业页', () => activateWork(session, first, true), { type: 'quiet', glyph: 'external', key: 'collection-' + key }),
            ]),
            ...works.map((work) => workRow(session, work, true)),
          ]));
        }
      } else {
        area.append(listFrame(results.map((work) => workRow(session, work, false))));
      }
      metaLine(area, '显示 ' + results.length + ' / ' + session.works.length + ' 项作业',
        session.worksTs ? '更新于 ' + formatAgo(now - session.worksTs) : '');
    });
  }

  function actionScope(session) {
    session.fileRequest?.abort();
    session.fileRequest = new AbortController();
    return requestScope(session, session.fileRequest.signal);
  }

  async function activateWork(session, work, collection = false) {
    const scope = actionScope(session);
    try {
      let destination = work.rawUrl;
      if (collection) destination = await workCollection(session, scope, work);
      else if (!workExpired(work, Date.now())) destination = await desktopWork(session, scope, work).catch(() => work.rawUrl);
      if (scope.valid()) await openTab(session, destination);
    } catch (error) {
      if (scope.valid()) notify(session, friendly(error));
    }
  }

  function orderedCourses(session) {
    const order = new Map(session.order.map((key, index) => [key, index]));
    return session.courses.slice().sort((a, b) => (order.get(courseKey(a)) ?? order.size) - (order.get(courseKey(b)) ?? order.size));
  }

  function courseImage(course) {
    const src = httpsUrl(course.img, COURSE_LIST_URL);
    const cover = el('span', { class: 'cxr-course-image' }, [icon('chapter')]);
    if (src) {
      const picture = el('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
      picture.addEventListener('error', () => picture.remove(), { once: true });
      cover.append(picture);
    }
    return cover;
  }

  function renderData(session, page) {
    if (session.folder) {
      renderFolder(session, page);
      return;
    }
    pageHeading(page, '课程资料', '查看各门课的课件、文件与资料目录。', [
      button(session.manage ? '完成管理' : '管理课程', () => {
        session.manage = !session.manage;
        render(session);
      }, { glyph: session.manage ? 'check' : 'settings', key: 'data-manage', pressed: session.manage }),
      button(session.status.loading ? '正在刷新' : '刷新课程', () => reloadCourses(session, true),
        { type: 'primary', glyph: 'refresh', key: 'data-refresh' }),
    ]);
    page.append(el('div', { class: 'cxr-toolbar' }, [
      search('搜索课程', session.courseSearch, 'course-search', (value) => {
        session.courseSearch = value;
        drawCourses(session);
      }),
      session.manage && el('span', { class: 'cxr-toolbar-help', text: '拖动课程或使用上移、下移按钮排序。' }),
    ]));
    renderStatus(session, page, () => reloadCourses(session, true));
    session.courseResults = el('div', { class: 'cxr-results', 'data-role': 'course-grid' });
    page.append(session.courseResults);
    drawCourses(session);
  }

  function drawCourses(session) {
    if (!session.courseResults || session.tab !== 'data' || session.folder) return;
    repaint(session, session.courseResults, (area) => {
      if (!session.coursesLoaded) {
        if (session.status.loading) area.append(loading('正在读取课程列表'));
        return;
      }
      const q = session.courseSearch.trim().toLowerCase();
      const ordered = orderedCourses(session);
      const visible = ordered.filter((course) => !session.hidden.has(courseKey(course)));
      const shown = visible.filter((course) => !q || course.name.toLowerCase().includes(q));
      if (shown.length) {
        const grid = el('div', { class: 'cxr-grid' }, shown.map((course) => courseCard(session, course, visible)));
        addDrag(session, grid);
        area.append(grid);
      } else {
        area.append(feedback('data', q ? '没有匹配的课程' : '暂无显示的课程',
          q ? '试试其他课程名。' : '可以刷新课程列表或恢复隐藏的课程。'));
      }
      const hidden = ordered.filter((course) => session.hidden.has(courseKey(course)));
      if (hidden.length) {
        const list = el('details', {
          class: 'cxr-hidden', open: session.hiddenOpen ? '' : null,
          ontoggle: (event) => { if (event.target.isConnected) session.hiddenOpen = event.target.open; },
        }, [
          el('summary', {}, [icon('eye'), el('span', { text: '已隐藏课程' }), tag(hidden.length + ' 门')]),
          listFrame(hidden.map((course) => el('div', { class: 'cxr-row' }, [
            el('strong', { class: 'cxr-row-title', text: course.name }),
            button('恢复显示', () => hideCourse(session, courseKey(course), false), {
              glyph: 'eye', key: 'restore-' + courseKey(course),
            }),
          ]))),
        ]);
        area.append(list);
      }
      metaLine(area, '显示 ' + shown.length + ' / ' + visible.length + ' 门课程');
    });
  }

  function courseCard(session, course, visible) {
    const key = courseKey(course);
    const inList = session.chapters.includes(key);
    const index = visible.indexOf(course);
    const title = [courseImage(course), el('strong', { class: 'cxr-course-title', text: course.name })];
    return el('article', {
      class: 'cxr-course', 'data-course': key, draggable: session.manage ? 'true' : 'false',
    }, [
      session.manage ? el('div', { class: 'cxr-course-open' }, [...title, icon('grip')]) :
        el('button', {
          class: 'cxr-course-open', type: 'button', 'data-focus': 'course-' + key,
          onclick: () => navigateFolder(session, course, []),
        }, [...title, icon('right')]),
      el('div', { class: 'cxr-course-foot' }, session.manage ? [
        button('上移 ' + course.name, () => moveCourse(session, key, courseKey(visible[index - 1])), {
          glyph: 'up', compact: true, key: 'up-' + key, disabled: index === 0,
        }),
        button('下移 ' + course.name, () => moveCourse(session, key, courseKey(visible[index + 1])), {
          glyph: 'down', compact: true, key: 'down-' + key, disabled: index === visible.length - 1,
        }),
        button((inList ? '移出章节名单 ' : '加入章节名单 ') + course.name, () => toggleChapter(session, key), {
          glyph: 'star', compact: true, key: 'star-' + key, pressed: inList,
        }),
        button('隐藏 ' + course.name, () => hideCourse(session, key, true), {
          glyph: 'eye', compact: true, key: 'hide-' + key,
        }),
      ] : [
        el('span', { class: 'cxr-course-link' }, [icon('data'), el('span', { text: '查看资料' })]),
        inList && tag('章节名单', 'active'),
      ]),
    ]);
  }

  function moveCourse(session, key, target) {
    if (!target || key === target) return;
    const known = orderedCourses(session).map(courseKey);
    const from = known.indexOf(key);
    const to = known.indexOf(target);
    if (from < 0 || to < 0) return;
    known.splice(from, 1);
    known.splice(to, 0, key);
    const set = new Set(known);
    session.order = [...known, ...session.order.filter((value) => !set.has(value))];
    savePreference(session, KEYS.order, session.order.slice(), '已更新课程顺序');
    drawCourses(session);
  }

  function addDrag(session, grid) {
    grid.addEventListener('dragstart', (event) => {
      const card = event.target.closest('[data-course]');
      if (!session.manage || !card) return;
      session.dragging = card.dataset.course;
      card.classList.add('cxr-dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', session.dragging);
    });
    const clear = () => grid.querySelectorAll('.cxr-drop').forEach((card) => card.classList.remove('cxr-drop'));
    grid.addEventListener('dragover', (event) => {
      const target = event.target.closest('[data-course]');
      if (!session.dragging || !target || target.dataset.course === session.dragging) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      clear();
      target.classList.add('cxr-drop');
    });
    grid.addEventListener('drop', (event) => {
      const target = event.target.closest('[data-course]');
      if (!session.dragging || !target) return;
      event.preventDefault();
      const key = session.dragging;
      session.dragging = '';
      clear();
      moveCourse(session, key, target.dataset.course);
    });
    grid.addEventListener('dragend', () => {
      session.dragging = '';
      grid.querySelector('.cxr-dragging')?.classList.remove('cxr-dragging');
      clear();
    });
  }

  function hideCourse(session, key, hide) {
    if (hide) {
      session.hidden.add(key);
      session.hiddenOpen = true;
    } else {
      session.hidden.delete(key);
    }
    savePreference(session, KEYS.hidden, [...session.hidden], hide ? '已隐藏课程' : '已恢复课程显示');
    updateNavigation(session);
    drawCourses(session);
  }

  function renderFolder(session, page) {
    const course = session.folder;
    const trail = session.folders;
    const folder = trail.at(-1);
    const cached = session.files.get(locationKey(session));
    page.append(el('nav', { class: 'cxr-breadcrumb', 'aria-label': '资料目录' }, [
      button('课程列表', () => navigateFolder(session, null, []), { glyph: 'back', type: 'quiet', key: 'course-back' }),
      folder && icon('right'),
      folder && button('根目录', () => navigateFolder(session, course, []), { type: 'quiet', key: 'course-root' }),
      ...trail.flatMap((part, index) => [
        icon('right'),
        index === trail.length - 1 ? el('span', { text: part.title, 'aria-current': 'page' }) :
          button(part.title, () => navigateFolder(session, course, trail.slice(0, index + 1)), { type: 'quiet', key: 'crumb-' + index }),
      ]),
    ]));
    pageHeading(page, folder ? folder.title : course.name, folder ? course.name : '课程资料', [
      button('打开原版课程', () => openTab(session, cached?.courseUrl || courseCourseUrl(course)), { glyph: 'external', key: 'course-original' }),
      cached?.dataUrl && button('原版资料', () => openTab(session, cached.dataUrl), { glyph: 'external', key: 'data-original' }),
      button(session.status.loading ? '正在刷新' : '刷新资料', () => reloadFolder(session, true),
        { type: 'primary', glyph: 'refresh', key: 'folder-refresh' }),
    ].filter(Boolean));
    renderStatus(session, page, () => reloadFolder(session, true));
    if (!cached) {
      if (session.status.loading) page.append(loading('正在读取资料'));
      return;
    }
    if (!cached.items.length) {
      page.append(feedback('data', folder ? '文件夹为空' : '暂无课程资料', '新资料上传后可以在这里查看。'));
      return;
    }
    page.append(listFrame(cached.items.map((item, index) => linkRow(item.title, item.kind === 'folder' ? 'data' : item.icon,
      item.time, [item.kind === 'folder' ? tag('文件夹') : item.kind === 'courseware' ? tag('教师课件') : null],
      () => activateItem(session, item), 'file-' + index))));
    metaLine(page, cached.items.length + ' 项资料');
  }

  async function activateItem(session, item) {
    if (item.kind === 'folder') {
      if (item.childUrl) navigateFolder(session, session.folder, [...session.folders, { title: item.title, url: item.childUrl }]);
      return;
    }
    const scope = actionScope(session);
    let url = item.url || item.fallbackUrl;
    if (item.previewApi) {
      try {
        const response = await fetchFromSite(scope, item.previewApi);
        const preview = JSON.parse(response.text);
        if (preview?.status && httpsUrl(preview.url, item.previewApi, true)) url = httpsUrl(preview.url, item.previewApi, true);
      } catch {
        // 预览接口不可用时使用学习通的原版预览页。
      }
    }
    if (scope.valid()) await openTab(session, url);
  }

  function toggleChapter(session, key) {
    const existing = session.chapters.includes(key);
    session.chapters = existing ? session.chapters.filter((entry) => entry !== key) : [...session.chapters, key];
    savePreference(session, KEYS.chapters, session.chapters.slice(), existing ? '已移出章节名单' : '已加入章节名单');
    updateNavigation(session);
    if (session.tab === 'data') drawCourses(session);
    else render(session);
  }

  function renderChapters(session, page) {
    pageHeading(page, '章节', '保存常用课程的章节入口。', [
      button(session.picker ? '完成添加' : '添加课程', () => {
        session.picker = !session.picker;
        render(session);
        if (session.picker) session.page.querySelector('[data-focus="chapter-search"]')?.focus();
      }, { glyph: session.picker ? 'check' : 'plus', key: 'chapter-add', type: 'primary', pressed: session.picker }),
      button(session.status.loading ? '正在刷新' : '刷新课程', () => reloadCourses(session, true), { glyph: 'refresh', key: 'chapter-refresh' }),
    ]);
    renderStatus(session, page, () => reloadCourses(session, true));
    if (session.chapters.length) {
      const map = new Map(session.courses.map((course) => [courseKey(course), course]));
      page.append(el('h2', { class: 'cxr-section-title', text: '我的课程' }));
      page.append(listFrame(session.chapters.map((key) => {
        const course = map.get(key);
        const name = course?.name || '课程 ' + key.split('_')[0];
        return el('div', { class: 'cxr-row cxr-manage-row' }, [
          el('span', { class: 'cxr-row-icon' }, [icon('chapter')]),
          el('strong', { class: 'cxr-row-title', text: name }),
          button('移除', () => toggleChapter(session, key), { type: 'quiet', key: 'chapter-remove-' + key }),
          button('打开章节', () => openTab(session, courseCourseUrl(course)), {
            glyph: 'external', key: 'chapter-open-' + key, disabled: !course,
          }),
        ]);
      })));
    } else if (!session.picker) {
      page.append(feedback('chapter', '章节名单为空', '添加课程，就能从这里进入原版章节页。'));
    }
    if (!session.picker) return;
    page.append(el('section', { class: 'cxr-picker', 'aria-label': '添加课程' }, [
      el('h2', { class: 'cxr-section-title', text: '可添加的课程' }),
      search('搜索课程', session.chapterSearch, 'chapter-search', (value) => {
        session.chapterSearch = value;
        drawChapterPicker(session);
      }),
      session.pickerResults = el('div', { class: 'cxr-results' }),
    ]));
    drawChapterPicker(session);
  }

  function drawChapterPicker(session) {
    repaint(session, session.pickerResults, (results) => {
      if (!session.coursesLoaded && session.status.loading) {
        results.append(loading('正在读取课程列表'));
        return;
      }
      if (!session.coursesLoaded && session.status.error) return;
      const q = session.chapterSearch.trim().toLowerCase();
      const courses = orderedCourses(session).filter((course) => !q || course.name.toLowerCase().includes(q));
      if (!courses.length) {
        results.append(feedback('chapter', '没有匹配的课程', '试试其他课程名。'));
        return;
      }
      results.append(listFrame(courses.map((course) => {
        const key = courseKey(course);
        const included = session.chapters.includes(key);
        return el('div', { class: 'cxr-row cxr-manage-row' }, [
          el('strong', { class: 'cxr-row-title', text: course.name }),
          button(included ? '移出名单' : '加入名单', () => toggleChapter(session, key), {
            glyph: included ? 'check' : 'plus', key: 'chapter-pick-' + key, pressed: included,
          }),
        ]);
      })));
    });
  }

  function renderMessages(session, page) {
    pageHeading(page, '消息', '查看学习通各消息入口的通知。', [
      button(session.status.loading ? '正在刷新' : '刷新消息', () => reloadMessages(session, true),
        { glyph: 'refresh', type: 'primary', key: 'message-refresh' }),
    ]);
    const data = session.messages;
    const sources = data?.sources || [];
    const originalSources = mergeSources(discoveredMessages(), session.messageLinks, defaultMsgSources());
    page.append(el('div', { class: 'cxr-toolbar cxr-messages-toolbar' }, [
      select('消息来源', [['', '全部来源'], ...sources.map((source) => [source.url, source.name])], session.messageSource,
        'message-source', (value) => { session.messageSource = value; render(session); }),
      el('details', { class: 'cxr-original-menu' }, [
        el('summary', {}, [icon('external'), el('span', { text: '原版消息入口' })]),
        el('div', { class: 'cxr-original-links' }, originalSources.map((source) =>
          button(source.name, () => openTab(session, source.url), { glyph: 'external' }))),
      ]),
    ]));
    renderStatus(session, page, () => reloadMessages(session, true));
    if (!data && session.status.loading) {
      page.append(loading('正在获取消息'));
      return;
    }
    if (!data) return;
    if (data.failed) metaLine(page, data.failed + ' 个消息入口暂不可用');
    const items = messageItems(session.messageSource ? sources.filter((source) => source.url === session.messageSource) : sources);
    if (!items.length) {
      page.append(feedback('msg', '暂无消息', '也可以通过原版消息入口查看。'));
      return;
    }
    page.append(listFrame(items.map((item, index) => linkRow(item.title, 'msg', item.from,
      [item.time && el('span', { class: 'cxr-message-time', text: item.time })],
      () => openTab(session, item.url), 'message-' + index))));
    metaLine(page, '共 ' + items.length + ' 条消息', '更新于 ' + formatAgo(Date.now() - data.ts));
  }

  function settingsSection(title, entries) {
    return el('section', { class: 'cxr-settings-section' }, [
      el('h2', { class: 'cxr-section-title', text: title }),
      listFrame(entries),
    ]);
  }

  function setting(title, description, action) {
    return el('div', { class: 'cxr-row cxr-setting' }, [
      el('div', { class: 'cxr-row-heading' }, [
        el('strong', { class: 'cxr-row-title', text: title }),
        el('span', { class: 'cxr-row-subtitle', text: description }),
      ]),
      action,
    ]);
  }

  function renderSettings(session, page) {
    pageHeading(page, '设置', '管理此账号的课程偏好和临时数据。');
    renderStatus(session, page);
    if (!session.account) page.append(errorBox('当前未识别到学习通账号，偏好只在本次打开期间保留。'));
    page.append(
      settingsSection('课程偏好', [
        setting('课程顺序', session.order.length ? '已保存 ' + session.order.length + ' 门课程的展示顺序。' : '当前使用学习通课程顺序。',
          button('恢复默认排序', () => {
            session.order = [];
            savePreference(session, KEYS.order, [], '已恢复默认排序');
            render(session);
          }, { key: 'settings-order' })),
        setting('隐藏的课程', '已隐藏 ' + session.hidden.size + ' 门课程。',
          button('全部恢复显示', () => {
            session.hidden.clear();
            savePreference(session, KEYS.hidden, [], '已恢复所有课程');
            render(session);
          }, { key: 'settings-hidden' })),
      ]),
      settingsSection('临时数据', [
        setting('作业与截止时间', '作业列表缓存 90 秒，详情截止时间定期重新校准。',
          button('清除作业缓存', () => clearCache(session, 'works'), { key: 'settings-works' })),
        setting('消息', '各消息入口的缓存有效期为 5 分钟。',
          button('清除消息缓存', () => clearCache(session, 'messages'), { key: 'settings-msg' })),
      ]),
      settingsSection('账号与兼容性', [
        setting('旧版空间偏好', '可将旧版课程顺序、隐藏、筛选和章节名单导入到此账号。',
          button('导入旧版偏好', () => promptMigration(session), {
            glyph: 'shield', key: 'settings-import', disabled: !session.account || !session.prefsLoaded,
          })),
        setting('学习通账号', session.profile.name || (session.account ? '已确认当前账号' : '等待账号信息'),
          button('打开登录页', () => openTab(session, LOGIN_PAGE_URL), { glyph: 'external', key: 'settings-login' })),
      ]),
    );
    if (session.confirmMigration) {
      const confirm = el('section', { class: 'cxr-confirm', 'aria-labelledby': 'cxr-import-title' }, [
        el('h2', { id: 'cxr-import-title', class: 'cxr-section-title', text: '确认旧偏好归属' }),
        el('p', { text: '请确认这份旧版偏好属于当前账号。已保存的账号偏好优先保留。' }),
        el('div', { class: 'cxr-actions' }, [
          button('确认归属并导入', () => migratePreferences(session), { type: 'primary', key: 'legacy-confirm' }),
          button('取消', () => {
            session.confirmMigration = false;
            render(session);
            session.page.querySelector('[data-focus="settings-import"]').focus();
          }, { key: 'legacy-cancel' }),
        ]),
      ]);
      page.append(confirm);
    }
  }

  function promptMigration(session) {
    session.confirmMigration = true;
    render(session);
    session.page.querySelector('[data-focus="legacy-confirm"]').focus();
  }

  async function clearCache(session, key) {
    const scope = requestScope(session, session.signal);
    try {
      if (key === 'works') {
        await writeAccount(scope, session, KEYS.works, null);
        await writeAccount(scope, session, KEYS.deadlines, null);
        session.works = [];
        session.worksLoaded = false;
        session.worksTs = 0;
        session.workLinks.clear();
      } else {
        await writeAccount(scope, session, KEYS.messages, null);
        session.messages = null;
      }
      notify(session, '已清除缓存，下次打开将重新获取');
      if (session.tab === (key === 'works' ? 'work' : 'msg')) startPage(session);
      else updateNavigation(session);
    } catch (error) {
      if (scope.valid()) notify(session, '清除失败。' + friendly(error));
    }
  }

  async function migratePreferences(session) {
    const scope = requestScope(session, session.signal);
    session.confirmMigration = false;
    render(session);
    session.page.querySelector('[data-focus="settings-import"]')?.focus();
    try {
      const local = await Promise.all(preferenceKeys.map((key) => readAccount(scope, session, key, null)));
      if (!session.hadUiPreference && !session.changedUiFilters) local[0] = null;
      const legacy = await Promise.all(preferenceKeys.map((key) => scope.run(() => settings.spaceGet(key, null))));
      const values = legacy.map((value, index) => oldPreference(preferenceKeys[index], value));
      if (!values.some((value, index) => value != null && local[index] == null)) {
        notify(session, '没有可补充的旧版偏好');
        return;
      }
      const owner = await scope.run(() => settings.spaceClaim(LEGACY_OWNER, session.account));
      if (owner !== session.account) {
        notify(session, '旧版偏好已归入另一账号');
        return;
      }
      let imported = 0;
      for (const [index, key] of preferenceKeys.entries()) {
        if (values[index] == null || local[index] != null) continue;
        const value = values[index];
        await writeAccount(scope, session, key, value);
        if (key === KEYS.order) session.order = value;
        else if (key === KEYS.hidden) session.hidden = new Set(value);
        else if (key === KEYS.chapters) session.chapters = value;
        else {
          session.ui = value;
          session.hadUiPreference = true;
        }
        imported++;
      }
      notify(session, '已导入 ' + imported + ' 类旧版偏好');
      render(session);
    } catch (error) {
      if (scope.valid()) notify(session, '导入未完成。' + friendly(error));
    }
  }

  function startWatching() {
    settingsWatch = settings.watch((snapshot) => setEnabled(!!snapshot && snapshot.enabled !== false && snapshot.modSpace !== false));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startWatching, { once: true });
  else startWatching();
  window.addEventListener('pagehide', () => {
    settingsWatch?.close();
    settingsWatch = null;
    setEnabled(false);
  });
  window.addEventListener('pageshow', () => { if (!settingsWatch) startWatching(); });
})();
