(function () {
  const PAGE_SIZE = 40;
  const REPO = 'wh7/byakuyakoku';
  const CAT = { all: '全部', x: 'X', art: '文章', vid: '视频', gh: 'GitHub', oth: '其他' };
  const CAT_ORDER = ['all', 'x', 'art', 'vid', 'gh', 'oth'];
  const AVATAR_COLORS = ['#1d9bf0', '#5b6ee1', '#d15b8a', '#c47d12', '#1f8a5b', '#7a6a58'];
  const HIDDEN_KEY = 'byaku.hidden';
  const TG_KEY = 'byaku.showTg';
  const PAT_KEY = 'byaku.pat';
  const TRASH_KEY = 'byaku.trash';
  const ROW_SQL = `id, u, c, d, t, s, a, an, tx, m, tg_url,
    CASE WHEN m IS NOT NULL AND m != '' AND m != '[]' THEN 1 ELSE 0 END AS has_m`;

  const state = {
    q: '',
    cat: 'all',
    sort: 'newest',
    account: '',
    tag: '',
    page: 1,
    selectedId: 0,
    maxPage: 1,
    showTg: false,
    selectMode: false,
    day: '', // byaku-day-view: '' = 全部, 'latest' = 最近一天, or 'YYYY-MM-DD'
  };
  const session = { login: '', authError: '' };

  const el = {
    q: document.getElementById('q'),
    sort: document.getElementById('sort'),
    cats: document.getElementById('cats'),
    accounts: document.getElementById('accounts'),
    tagFilters: document.getElementById('tagFilters'),
    accountFold: document.getElementById('accountFold'),
    tagFold: document.getElementById('tagFold'),
    accountSummary: document.getElementById('accountSummary'),
    tagSummary: document.getElementById('tagSummary'),
    activeFilters: document.getElementById('activeFilters'),
    list: document.getElementById('list'),
    feed: document.getElementById('feed'),
    feedPanel: document.getElementById('feedPanel'),
    listPanel: document.getElementById('listPanel'),
    resultInfo: document.getElementById('resultInfo'),
    pageForm: document.getElementById('pageForm'),
    pageInput: document.getElementById('pageInput'),
    pageMax: document.getElementById('pageMax'),
    prevBtn: document.getElementById('prevBtn'),
    nextBtn: document.getElementById('nextBtn'),
    showTg: document.getElementById('showTg'),
    selectModeBtn: document.getElementById('selectModeBtn'),
    selectPageBtn: document.getElementById('selectPageBtn'),
    clearPickBtn: document.getElementById('clearPickBtn'),
    deleteBtn: document.getElementById('deleteBtn'),
    localHideBtn: document.getElementById('localHideBtn'),
    exportBtn: document.getElementById('exportBtn'),
    restoreLocalBtn: document.getElementById('restoreLocalBtn'),
    restoreRepoBtn: document.getElementById('restoreRepoBtn'),
    pickInfo: document.getElementById('pickInfo'),
    backBtn: document.getElementById('backBtn'),
    clearBtn: document.getElementById('clearBtn'),
    sub: document.getElementById('sub'),
    notice: document.getElementById('notice'),
    header: document.getElementById('header'),
    toolbar: document.getElementById('toolbar'),
    adminBtn: document.getElementById('adminBtn'),
    adminDialog: document.getElementById('adminDialog'),
    adminForm: document.getElementById('adminForm'),
    patInput: document.getElementById('patInput'),
    loginBtn: document.getElementById('loginBtn'),
    logoutBtn: document.getElementById('logoutBtn'),
    adminClose: document.getElementById('adminClose'),
    adminMsg: document.getElementById('adminMsg'),
    dayToggle: document.getElementById('dayToggle'),
    dayNav: document.getElementById('dayNav'),
    dayPrev: document.getElementById('dayPrev'),
    dayNext: document.getElementById('dayNext'),
    dayInput: document.getElementById('dayInput'),
    dayLatest: document.getElementById('dayLatest'),
    dayInfo: document.getElementById('dayInfo'),
  };

  let db = null;
  let SQLNS = null;
  let topAccounts = [];
  let topTags = [];
  let previewToken = 0;
  let widgetsPromise = null;
  let qTimer = 0;
  let listScroll = 0;
  let busy = false;
  const narrowMq = window.matchMedia('(max-width: 899px)');
  const hidden = new Set();
  const picked = new Set();
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  let days = []; // collection days (GMT+8, from saved_at) that have items, newest first

  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[ch]);
  }

  function linkify(text) {
    return esc(text).replace(/https?:\/\/[^\s<]+/g, (url) => {
      let core = url;
      let trail = '';
      while (core.length && /[),.;\]]$/.test(core)) {
        trail = core.slice(-1) + trail;
        core = core.slice(0, -1);
      }
      if (!core) return url;
      return `<a href="${core}" target="_blank" rel="noopener noreferrer">${core}</a>${trail}`;
    });
  }

  function withName(raw, name) {
    try {
      const u = new URL(raw);
      if (u.hostname !== 'pbs.twimg.com') return raw;
      if (u.searchParams.get('name') !== 'small') return raw;
      u.searchParams.set('name', name);
      return u.toString();
    } catch {
      return raw;
    }
  }

  function safeSrc(url) {
    if (typeof url !== 'string' || !url || url.includes('..') || url.includes('\\')) return '';
    if (url.startsWith('media/')) return url;
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' || u.protocol === 'http:') return url;
    } catch {
      return '';
    }
    return '';
  }

  function parseMedia(raw) {
    if (!raw) return [];
    let arr;
    try {
      arr = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const item of arr) {
      if (typeof item === 'string') {
        const src = safeSrc(item);
        if (!src) continue;
        out.push({ src, remote: src.startsWith('media/') ? '' : src });
      } else if (item && typeof item === 'object') {
        const src = safeSrc(typeof item.src === 'string' ? item.src : '');
        const remote = safeSrc(typeof item.remote === 'string' ? item.remote : '');
        const show = src || remote;
        if (show) out.push({ src: show, remote: remote && remote.startsWith('http') ? remote : '' });
      }
    }
    return out;
  }

  function mediaChain(entry) {
    const chain = [];
    const push = (url) => {
      const src = safeSrc(url);
      if (src && !chain.includes(src)) chain.push(src);
    };
    push(entry.src);
    push(entry.remote);
    const remote = entry.remote || (String(entry.src || '').startsWith('http') ? entry.src : '');
    if (/^https?:\/\/pbs\.twimg\.com\//i.test(remote)) {
      push(withName(remote, 'small'));
      push(withName(remote, 'large'));
    }
    return chain;
  }

  function mediaHref(entry, chain) {
    const remote = (entry.remote && entry.remote.startsWith('http') && entry.remote)
      || chain.find((url) => url.startsWith('http'))
      || chain[0];
    return withName(remote, 'orig');
  }

  function initials(name, handle) {
    const words = (name || '').match(/\p{L}+/gu) || [];
    const latin = (word) => /^\p{Script=Latin}/u.test(word);
    if (words.length >= 2 && latin(words[0]) && latin(words[1])) {
      return (words[0][0] + words[1][0]).toUpperCase();
    }
    if (words.length) return [...words[0]][0].toUpperCase();
    const h = (handle || '?').replace(/^@/, '');
    return (h[0] || '?').toUpperCase();
  }

  function avatarColor(key) {
    let h = 0;
    for (const ch of key || '?') h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }

  function timeLabel(t) {
    if (!t) return '';
    const abs = t.replace('T', ' ').slice(0, 16);
    const d = new Date(t);
    if (Number.isNaN(d.getTime())) return abs;
    const delta = Date.now() - d.getTime();
    if (delta < 0) return abs;
    const min = Math.round(delta / 60000);
    let rel = '刚刚';
    if (min >= 525600) rel = `${Math.floor(min / 525600)} 年前`;
    else if (min >= 43200) rel = `${Math.floor(min / 43200)} 个月前`;
    else if (min >= 10080) rel = `${Math.floor(min / 10080)} 周前`;
    else if (min >= 1440) rel = `${Math.floor(min / 1440)} 天前`;
    else if (min >= 60) rel = `${Math.floor(min / 60)} 小时前`;
    else if (min >= 1) rel = `${min} 分钟前`;
    return `${abs} · ${rel}`;
  }

  function statusId(url) {
    const m = String(url || '').match(/\/status\/(\d+)/);
    return m ? m[1] : '';
  }

  function decodePart(value) {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  function parseReddit(raw) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const parts = url.pathname.split('/').filter(Boolean);
    if (host === 'redd.it') {
      const id = parts[0] || '';
      if (!/^[a-z0-9]+$/i.test(id)) return null;
      return { sub: '', postId: id, commentId: '' };
    }
    if (host !== 'reddit.com' && !host.endsWith('.reddit.com')) return null;
    if (parts[0] === 'gallery' && /^[a-z0-9]+$/i.test(parts[1] || '')) {
      return { sub: '', postId: parts[1], commentId: '' };
    }
    const ci = parts.indexOf('comments');
    if (ci < 0 || !/^[a-z0-9]+$/i.test(parts[ci + 1] || '')) return null;
    let sub = '';
    if ((parts[0] === 'r' || parts[0] === 'user') && parts[1]) sub = decodePart(parts[1]);
    const commentId = /^[a-z0-9]+$/i.test(parts[ci + 3] || '') ? parts[ci + 3] : '';
    return { sub, postId: parts[ci + 1], commentId };
  }

  function parseYouTube(raw) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    let host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') host = 'youtube.com';
    if (host !== 'youtu.be' && host !== 'youtube.com' && !host.endsWith('.youtube.com')) return null;
    const parts = url.pathname.split('/').filter(Boolean);
    let id = '';
    if (host === 'youtu.be') id = parts[0] || '';
    else if (parts[0] === 'watch' || url.searchParams.get('v')) id = url.searchParams.get('v') || '';
    else if (['shorts', 'live', 'embed', 'v', 'e'].includes(parts[0])) id = parts[1] || '';
    id = String(id).replace(/[^A-Za-z0-9_-].*$/, '');
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    return { id };
  }

  function parseGitHub(raw) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    const parts = url.pathname.split('/').filter(Boolean).map(decodePart);
    if (host === 'gist.github.com') {
      const owner = parts.length >= 2 ? parts[0] : '';
      const gistId = parts.length >= 2 ? parts[1] : (parts[0] || '');
      return { owner, repo: '', kind: 'gist', number: gistId.slice(0, 7), path: '' };
    }
    if (host.endsWith('.github.io') && host !== 'github.io') {
      const owner = host.slice(0, -'.github.io'.length);
      return { owner, repo: '', kind: 'pages', number: '', path: parts.join('/') };
    }
    if (host !== 'github.com') return null;
    const owner = parts[0] || '';
    const repo = parts[1] || '';
    const section = (parts[2] || '').toLowerCase();
    let kind = repo ? 'repo' : 'user';
    let number = '';
    let path = '';
    if ((section === 'issues' || section === 'pull' || section === 'discussions') && parts[3]) {
      kind = section === 'issues' ? 'issue' : section === 'pull' ? 'pr' : 'discussion';
      number = parts[3];
    } else if (section === 'commit' && parts[3]) {
      kind = 'commit';
      number = parts[3].slice(0, 7);
    } else if (section === 'releases') {
      kind = 'releases';
      path = parts.slice(3).join('/');
    } else if (section === 'blob' || section === 'tree') {
      kind = section;
      path = parts.slice(3).join('/');
    } else if (section === 'wiki') kind = 'wiki';
    else if (section === 'actions') kind = 'actions';
    else if (section) {
      kind = 'path';
      path = parts.slice(2).join('/');
    }
    return { owner, repo, kind, number, path };
  }

  const GH_KIND = {
    repo: '仓库',
    user: '用户',
    issue: 'Issue',
    pr: 'Pull request',
    discussion: 'Discussion',
    commit: 'Commit',
    releases: 'Releases',
    blob: '文件',
    tree: '目录',
    gist: 'Gist',
    pages: 'GitHub Pages',
    wiki: 'Wiki',
    actions: 'Actions',
    path: '路径',
  };

  function escapeReg(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function githubKindLabel(info) {
    const base = GH_KIND[info.kind] || 'GitHub';
    if (info.number && (info.kind === 'issue' || info.kind === 'pr' || info.kind === 'discussion' || info.kind === 'gist' || info.kind === 'commit')) {
      return info.kind === 'issue' || info.kind === 'pr' || info.kind === 'discussion'
        ? `${base} #${info.number}`
        : `${base} ${info.number}`;
    }
    return base;
  }

  function tidyGitHubNote(text, info) {
    let t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t || !info || !info.owner) return t;
    t = t.replace(/\s*[·•|]\s*GitHub\s*$/i, '').trim();
    const pair = info.repo ? `${info.owner}/${info.repo}` : info.owner;
    const pairRe = escapeReg(pair);
    t = t.replace(new RegExp(`^GitHub\\s*[–—-]\\s*${pairRe}\\s*[:：]\\s*`, 'i'), '');
    t = t.replace(new RegExp(`^${pairRe}\\s*[:：]\\s*`, 'i'), '');
    let matched = t.match(new RegExp(`^(.*?)\\s*[·•|]\\s*(?:Issue|Pull Request|Discussion)\\s*#\\d+\\s*[·•|]\\s*${pairRe}\\s*$`, 'i'));
    if (matched && matched[1].trim()) return matched[1].trim();
    matched = t.match(new RegExp(`^(.*?)\\s*[·•|]\\s*${pairRe}\\s*[·•|]\\s*(?:Issue|Pull Request|Discussion)\\s*#\\d+\\s*$`, 'i'));
    if (matched && matched[1].trim()) return matched[1].trim();
    if (info.kind === 'releases' && new RegExp(`^(?:Releases|Tags)\\s*[·•|]\\s*${pairRe}\\s*$`, 'i').test(t)) return '';
    return t.trim();
  }

  function shortUrl(raw) {
    try {
      const url = new URL(raw);
      const path = url.pathname === '/' ? '' : url.pathname;
      let text = `${url.hostname.replace(/^www\./, '')}${path}`;
      if (url.search) {
        const q = url.search.slice(1);
        text += `?${q.length > 64 ? `${q.slice(0, 64)}…` : q}`;
      }
      try {
        return decodeURI(text);
      } catch {
        return text;
      }
    } catch {
      return String(raw || '');
    }
  }

  function videoPlatform(row) {
    const domain = String(row.d || '').toLowerCase();
    if (domain.includes('bilibili')) return '哔哩哔哩';
    if (domain.includes('tiktok')) return 'TikTok';
    return row.d || '视频';
  }

  function isNarrow() {
    return narrowMq.matches;
  }

  function hiddenClause() {
    const ids = [...hidden].filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) return '';
    return `id NOT IN (${ids.join(',')})`;
  }

  function loadHidden() {
    hidden.clear();
    try {
      const arr = JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]');
      if (Array.isArray(arr)) {
        for (const id of arr) {
          const n = Number(id);
          if (Number.isInteger(n) && n > 0) hidden.add(n);
        }
      }
    } catch {
      hidden.clear();
    }
  }

  function saveHidden() {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
  }

  function loadTrash() {
    try {
      const arr = JSON.parse(localStorage.getItem(TRASH_KEY) || '[]');
      return Array.isArray(arr) ? arr.filter((line) => typeof line === 'string' && line.trim()) : [];
    } catch {
      return [];
    }
  }

  function rememberTrash(lines) {
    const next = [];
    let size = 0;
    for (const line of [...lines, ...loadTrash()]) {
      if (typeof line !== 'string' || !line.trim() || next.includes(line)) continue;
      if (size + line.length > 1800000 || next.length >= 300) break;
      next.push(line);
      size += line.length;
    }
    localStorage.setItem(TRASH_KEY, JSON.stringify(next));
  }

  function forgetTrash(lines) {
    const drop = new Set(lines);
    localStorage.setItem(TRASH_KEY, JSON.stringify(loadTrash().filter((line) => !drop.has(line))));
  }

  function tokenNow() {
    return localStorage.getItem(PAT_KEY) || '';
  }

  function tgAnchor(url) {
    if (!state.showTg || !url) return '';
    return `<a class="tg-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Telegram 原消息</a>`;
  }

  function normDay(raw) {
    const v = String(raw || '').trim();
    if (v === 'latest' || v === 'today' || v === '1') return 'latest';
    return DAY_RE.test(v) ? v : '';
  }

  function nextDate(day) {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  function prevDate(day) {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }

  function activeDay() {
    if (!state.day) return '';
    if (state.day === 'latest') return days[0] || '';
    return state.day;
  }

  function dayLabel(day) {
    if (!day) return '';
    const d = new Date(`${day}T00:00:00Z`);
    return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 周${WEEK[d.getUTCDay()]}`;
  }

  function loadDays() {
    const hide = hiddenClause();
    days = all(
      `SELECT substr(t, 1, 10) AS day, COUNT(*) AS n FROM items WHERE t != ''${hide ? ` AND ${hide}` : ''} GROUP BY day ORDER BY day DESC`
    ).map((row) => row.day).filter((day) => DAY_RE.test(day));
  }

  function renderDayBar(total) {
    const on = Boolean(state.day);
    const day = activeDay();
    el.dayToggle.classList.toggle('active', on);
    el.dayToggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    el.dayNav.hidden = !on;
    if (!on) return;
    el.dayInput.value = day;
    if (days.length) {
      el.dayInput.min = days[days.length - 1];
      el.dayInput.max = days[0];
    }
    const older = days.find((d) => d < day);
    const newer = [...days].reverse().find((d) => d > day);
    el.dayPrev.disabled = !older;
    el.dayNext.disabled = !newer;
    el.dayLatest.hidden = state.day === 'latest' || day === days[0];
    const latestTag = day && day === days[0] ? '（最近一天）' : '';
    el.dayInfo.textContent = day ? `${dayLabel(day)}${latestTag} · ${total} 条` : '还没有数据';
  }

  function setDay(value) {
    state.day = normDay(value);
    refresh({ resetPage: true, clearSelection: true, scrollList: true, history: 'push' });
  }

  function readUrl() {
    const params = new URLSearchParams(location.search);
    const cat = params.get('c') || 'all';
    const page = parseInt(params.get('p') || '1', 10);
    const selected = parseInt(params.get('id') || '0', 10);
    return {
      q: params.get('q') || '',
      cat: Object.prototype.hasOwnProperty.call(CAT, cat) ? cat : 'all',
      sort: params.get('sort') === 'oldest' ? 'oldest' : 'newest',
      account: params.get('a') || '',
      tag: params.get('tag') || '',
      day: normDay(params.get('day') || ''),
      page: Number.isFinite(page) && page > 0 ? page : 1,
      selectedId: Number.isFinite(selected) && selected > 0 ? selected : 0,
    };
  }

  function applyUrl() {
    const url = readUrl();
    state.q = url.q;
    state.cat = url.cat;
    state.sort = url.sort;
    state.account = url.account;
    state.tag = url.tag;
    state.day = url.day;
    state.page = url.page;
    state.selectedId = hidden.has(url.selectedId) ? 0 : url.selectedId;
    el.q.value = state.q;
    el.sort.value = state.sort;
  }

  function writeUrl(mode) {
    const url = new URL(location.href);
    url.search = '';
    if (state.q) url.searchParams.set('q', state.q);
    if (state.cat !== 'all') url.searchParams.set('c', state.cat);
    if (state.sort !== 'newest') url.searchParams.set('sort', state.sort);
    if (state.account) url.searchParams.set('a', state.account);
    if (state.tag) url.searchParams.set('tag', state.tag);
    if (state.day) url.searchParams.set('day', state.day);
    if (state.page > 1) url.searchParams.set('p', String(state.page));
    if (state.selectedId) url.searchParams.set('id', String(state.selectedId));
    const next = `${url.pathname}${url.search}`;
    const cur = `${location.pathname}${location.search}`;
    if (next === cur) return;
    history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', next);
  }

  function showPlainNotice(text) {
    el.notice.hidden = !text;
    el.notice.textContent = text || '';
  }

  function showCommit(sha, verb) {
    el.notice.hidden = false;
    el.notice.replaceChildren();
    el.notice.append(`${verb} `);
    if (/^[0-9a-f]{7,40}$/i.test(sha)) {
      const link = document.createElement('a');
      link.href = `https://github.com/${REPO}/commit/${sha}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = sha.slice(0, 7);
      el.notice.append(link);
    } else {
      el.notice.append(String(sha || ''));
    }
    el.notice.append('。Pages 可能要一两分钟才更新。');
  }

  function renderSub() {
    if (!db) return;
    const visible = all(`SELECT COUNT(*) AS n FROM items WHERE ${hiddenClause() || '1=1'}`)[0].n;
    let auth = '未登录，删除只保存在本机';
    if (session.login) auth = `已登录 ${session.login}，删除会提交到仓库`;
    else if (session.authError) auth = session.authError;
    el.sub.textContent = `${visible} 条 · ${auth}`;
  }

  function renderBatch() {
    const on = state.selectMode;
    const signed = Boolean(session.login);
    el.selectModeBtn.classList.toggle('active', on);
    el.selectModeBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    el.selectModeBtn.textContent = on ? '完成' : '多选';
    el.selectPageBtn.hidden = !on;
    el.clearPickBtn.hidden = !on;
    el.deleteBtn.hidden = !on;
    el.deleteBtn.disabled = busy || picked.size === 0;
    el.deleteBtn.textContent = signed ? '从仓库删除' : '本机隐藏';
    el.localHideBtn.hidden = !on || !signed;
    el.localHideBtn.disabled = busy || picked.size === 0;
    el.exportBtn.hidden = hidden.size === 0;
    el.restoreLocalBtn.hidden = hidden.size === 0;
    const trash = loadTrash().length;
    el.restoreRepoBtn.hidden = !signed || trash === 0;
    el.restoreRepoBtn.disabled = busy;
    el.restoreRepoBtn.textContent = trash ? `恢复到仓库 (${trash})` : '恢复到仓库';
    const bits = [];
    if (on) bits.push(`已选 ${picked.size}`);
    if (hidden.size) bits.push(`本机已隐藏 ${hidden.size}`);
    if (signed) bits.push('提交到 master');
    else bits.push('未登录，只改本机');
    el.pickInfo.textContent = bits.join(' · ');
  }

  function loadFacets() {
    loadDays();
    const hide = hiddenClause();
    const where = hide ? ` AND ${hide}` : '';
    topAccounts = all(
      `SELECT a, COUNT(*) AS n FROM items WHERE c = 'x' AND a != ''${where} GROUP BY a ORDER BY n DESC, a LIMIT 24`
    );
    const tagWhere = hide ? `WHERE item_id NOT IN (${[...hidden].filter((n) => Number.isInteger(n) && n > 0).join(',')})` : '';
    topTags = all(`SELECT tag, COUNT(*) AS n FROM item_tags ${tagWhere} GROUP BY tag ORDER BY n DESC, tag LIMIT 36`);
    el.accounts.innerHTML = '';
    el.tagFilters.innerHTML = '';
  }

  function likePattern(q) {
    return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  }

  function all(sql, params = []) {
    const stmt = db.prepare(sql);
    if (params.length) stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }

  function filters(includeCat) {
    const clauses = [];
    const params = [];
    if (includeCat && state.cat !== 'all') {
      clauses.push('c = ?');
      params.push(state.cat);
    }
    if (state.account) {
      clauses.push('a = ?');
      params.push(state.account);
    }
    if (state.tag) {
      clauses.push('id IN (SELECT item_id FROM item_tags WHERE tag = ?)');
      params.push(state.tag);
    }
    const day = activeDay();
    if (day) {
      clauses.push('t >= ? AND t < ?');
      params.push(`${day}T00:00:00`, `${nextDate(day)}T00:00:00`);
    }
    const hide = hiddenClause();
    if (hide) clauses.push(hide);
    const q = state.q.trim();
    if (q) {
      const p = likePattern(q);
      const acc = q.startsWith('@') ? q.slice(1) : q;
      const pAcc = likePattern(acc);
      clauses.push(`(
        ifnull(u,'') LIKE ? ESCAPE '\\'
        OR ifnull(d,'') LIKE ? ESCAPE '\\'
        OR ifnull(s,'') LIKE ? ESCAPE '\\'
        OR ifnull(an,'') LIKE ? ESCAPE '\\'
        OR ifnull(tx,'') LIKE ? ESCAPE '\\'
        OR ifnull(tg,'') LIKE ? ESCAPE '\\'
        OR ifnull(a,'') LIKE ? ESCAPE '\\'
        OR ('@' || ifnull(a,'')) LIKE ? ESCAPE '\\'
        OR ifnull(tg_url,'') LIKE ? ESCAPE '\\'
      )`);
      params.push(p, p, p, p, p, p, pAcc, p, p);
    }
    return { sql: clauses.length ? clauses.join(' AND ') : '1=1', params };
  }

  function listTitle(row) {
    const raw = row.s || (row.a ? `${parseReddit(row.u) ? 'u/' : '@'}${row.a}` : '') || row.u;
    return String(raw).replace(/\s+/g, ' ').trim();
  }

  function listHandle(row) {
    if (row.a) return `${parseReddit(row.u) ? 'u/' : '@'}${row.a}`;
    return row.d || '';
  }

  function renderCats(counts) {
    el.cats.innerHTML = CAT_ORDER.map((c) => {
      const active = state.cat === c ? ' active' : '';
      const n = counts[c] || 0;
      return `<button type="button" class="chip${active}" data-c="${c}">${CAT[c]}<span class="n">${n}</span></button>`;
    }).join('');
  }

  function renderAccounts() {
    const show = state.cat === 'all' || state.cat === 'x';
    el.accountFold.hidden = !show;
    el.accountSummary.textContent = state.account ? `账号 · @${state.account}` : '账号';
    if (!show) return;
    if (!el.accounts.childElementCount) {
      el.accounts.innerHTML = [
        `<button type="button" class="acc" data-a="">全部账号</button>`,
        ...topAccounts.map((row) =>
          `<button type="button" class="acc" data-a="${esc(row.a)}">@${esc(row.a)}<span class="n">${row.n}</span></button>`
        ),
      ].join('');
    }
    for (const btn of el.accounts.querySelectorAll('[data-a]')) {
      btn.classList.toggle('active', (btn.dataset.a || '') === state.account);
    }
  }

  function renderTagFilters() {
    el.tagSummary.textContent = state.tag ? `标签 · ${state.tag}` : '标签';
    if (!el.tagFilters.childElementCount) {
      el.tagFilters.innerHTML = [
        `<button type="button" class="tag-chip" data-tg="">全部标签</button>`,
        ...topTags.map((row) =>
          `<button type="button" class="tag-chip" data-tg="${esc(row.tag)}">${esc(row.tag)}<span class="n">${row.n}</span></button>`
        ),
      ].join('');
    }
    for (const btn of el.tagFilters.querySelectorAll('[data-tg]')) {
      btn.classList.toggle('active', (btn.dataset.tg || '') === state.tag);
    }
  }

  function renderActiveFilters() {
    const bits = [];
    if (state.account) {
      bits.push(`<button type="button" class="acc active" data-clear="account">@${esc(state.account)} ×</button>`);
    }
    if (state.tag) {
      bits.push(`<button type="button" class="tag-chip active" data-clear="tag">${esc(state.tag)} ×</button>`);
    }
    el.activeFilters.innerHTML = bits.join('');
    el.activeFilters.hidden = bits.length === 0;
  }

  function renderList(rows, total) {
    el.resultInfo.textContent = `${total} 条 · 第 ${state.page} / ${state.maxPage} 页`;
    el.pageMax.textContent = `/ ${state.maxPage}`;
    el.pageInput.value = String(state.page);
    el.pageInput.max = String(state.maxPage);
    el.prevBtn.disabled = state.page <= 1;
    el.nextBtn.disabled = state.page >= state.maxPage;
    if (!rows.length) {
      el.list.innerHTML = '<p class="empty">没有匹配</p>';
      return;
    }
    el.list.innerHTML = rows.map((row) => {
      const on = row.id === state.selectedId;
      const title = listTitle(row);
      const handle = listHandle(row);
      const pick = state.selectMode
        ? `<input class="pick" type="checkbox" aria-label="选择" ${picked.has(row.id) ? 'checked' : ''}>`
        : '';
      return `<div class="item${on ? ' active' : ''}${state.selectMode ? ' selecting' : ''}" role="listitem" tabindex="0" data-id="${row.id}" aria-current="${on ? 'true' : 'false'}" title="${esc(title)}">
        ${pick}
        <span class="badge ${esc(row.c)}">${CAT[row.c] || esc(row.c)}</span>
        <span class="line">
          <span class="title">${esc(title)}</span>
          ${handle ? `<span class="handle">${esc(handle)}</span>` : ''}
        </span>
        <span class="date">${esc((row.t || '').slice(0, 10))}</span>
      </div>`;
    }).join('');
  }

  function mediaGrid(entries, eager, extraClass) {
    const ready = [];
    for (const entry of entries) {
      const chain = mediaChain(entry);
      if (!chain.length) continue;
      ready.push({ chain, href: mediaHref(entry, chain) });
    }
    if (!ready.length) return '';
    const n = ready.length;
    const cells = ready.map((item) => {
      const loading = eager ? 'eager' : 'lazy';
      return `<a class="cell" href="${esc(item.href)}" target="_blank" rel="noopener noreferrer" aria-label="查看大图"><img class="pending" src="${esc(item.chain[0])}" data-chain="${esc(JSON.stringify(item.chain))}" alt="" referrerpolicy="no-referrer" decoding="async" loading="${loading}"></a>`;
    }).join('');
    const extra = extraClass ? ` ${extraClass}` : '';
    return `<div class="media n${n}${extra}">${cells}</div>`;
  }

  function fitSingle(img) {
    const cell = img.parentElement;
    if (!cell || !cell.parentElement || !cell.parentElement.classList.contains('n1')) return;
    if (!img.naturalWidth || !img.naturalHeight) return;
    cell.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
  }

  function bindImages(root) {
    for (const img of root.querySelectorAll('img[data-chain]')) {
      let chain = [];
      try { chain = JSON.parse(img.dataset.chain); } catch { chain = []; }
      let step = 0;
      const cell = img.parentElement;
      const fail = () => {
        step += 1;
        if (step < chain.length) {
          img.classList.add('pending');
          img.src = chain[step];
          return;
        }
        img.classList.add('broken');
        if (cell) cell.classList.add('failed');
      };
      img.addEventListener('load', () => {
        img.classList.remove('pending');
        if (cell) cell.classList.remove('failed');
        fitSingle(img);
      });
      img.addEventListener('error', fail);
      if (img.complete) {
        if (img.naturalWidth) {
          img.classList.remove('pending');
          fitSingle(img);
        } else {
          fail();
        }
      }
    }
  }

  function mountRedditEmbed(pageUrl, host, token, card) {
    let embedPath = '';
    try {
      const url = new URL(pageUrl);
      const hostName = url.hostname.toLowerCase();
      if (hostName === 'redd.it' || hostName.endsWith('.redd.it')) return;
      if (!/\/comments\/[a-z0-9]+/i.test(url.pathname) && !/^\/gallery\/[a-z0-9]+/i.test(url.pathname)) return;
      embedPath = url.pathname.replace(/^\//, '');
      if (!embedPath.endsWith('/')) embedPath += '/';
    } catch {
      return;
    }
    const iframe = document.createElement('iframe');
    const src = new URL(`https://embed.reddit.com/${embedPath}`);
    src.searchParams.set('embed', 'true');
    src.searchParams.set('theme', 'light');
    src.searchParams.set('showmedia', 'true');
    src.searchParams.set('ref_source', 'embed');
    src.searchParams.set('ref', 'share');
    iframe.src = src.toString();
    iframe.title = 'Reddit';
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
    iframe.setAttribute('scrolling', 'no');
    iframe.style.height = '0px';
    host.appendChild(iframe);
    const stop = () => window.removeEventListener('message', onMsg);
    function onMsg(ev) {
      if (ev.source !== iframe.contentWindow) return;
      let data = ev.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch { return; }
      }
      if (!data || data.type !== 'resize.embed') return;
      const height = Number(data.data);
      if (token !== previewToken || !(height > 24)) return;
      iframe.style.height = `${Math.round(height)}px`;
      const custom = card.querySelector('.custom-card');
      if (custom) custom.hidden = true;
      stop();
    }
    window.addEventListener('message', onMsg);
    setTimeout(() => {
      stop();
      if (!iframe.isConnected || token !== previewToken) return;
      if (iframe.offsetHeight < 24) iframe.remove();
    }, 5000);
  }

  function loadWidgets() {
    if (tokenNow()) return Promise.reject(new Error('token'));
    if (window.twttr && window.twttr.widgets) return Promise.resolve(window.twttr);
    if (!widgetsPromise) {
      widgetsPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://platform.twitter.com/widgets.js';
        s.async = true;
        s.onload = () => {
          const tw = window.twttr;
          if (tw && tw.ready) tw.ready(() => resolve(tw));
          else if (tw && tw.widgets) resolve(tw);
          else reject(new Error('widgets'));
        };
        s.onerror = () => reject(new Error('widgets'));
        document.head.appendChild(s);
      });
      widgetsPromise = widgetsPromise.catch((err) => {
        widgetsPromise = null;
        throw err;
      });
    }
    return widgetsPromise;
  }

  async function mountEmbed(status, host, token, card) {
    if (tokenNow()) return;
    let tw;
    try {
      tw = await loadWidgets();
    } catch {
      return;
    }
    if (token !== previewToken || !tw || !tw.widgets) return;
    let node = null;
    try {
      node = await tw.widgets.createTweet(status, host, {
        theme: 'light',
        dnt: true,
        conversation: 'none',
        align: 'center',
      });
    } catch {
      return;
    }
    if (node) await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (token !== previewToken) {
      host.replaceChildren();
      return;
    }
    const height = Math.max(node ? node.offsetHeight : 0, host.offsetHeight);
    if (node && height > 24) {
      const custom = card.querySelector('.custom-card');
      if (custom) custom.hidden = true;
      return;
    }
    if (!host.querySelector('iframe')) host.replaceChildren();
  }

  function cardShell(it, kind, inner) {
    const selected = it.id === state.selectedId ? ' selected' : '';
    const embed = kind === 'x' || kind === 'reddit' ? '<div class="embed-host"></div>' : '';
    return `<article class="card${selected}" data-id="${it.id}" data-kind="${kind}" data-url="${esc(it.u)}">${embed}${inner}</article>`;
  }

  function renderCard(it, index) {
    const media = parseMedia(it.m);
    const eager = index < 2;
    if (it.c === 'x') {
      const handle = it.a ? `@${it.a}` : '';
      const name = it.an || handle || 'X';
      const mark = initials(it.an, it.a);
      const when = timeLabel(it.t);
      const body = it.tx || it.s || '';
      return cardShell(it, 'x', `
        <div class="tweet custom-card">
          <div class="tweet-h">
            <div class="avatar" style="background:${avatarColor(it.a || name)}" aria-hidden="true">${esc(mark)}</div>
            <div class="who">
              <span class="name">${esc(name)}</span>
              ${handle ? `<span class="handle">${esc(handle)}</span>` : ''}
              ${when ? `<span class="when">· ${esc(when)}</span>` : ''}
            </div>
          </div>
          ${body ? `<div class="tweet-body">${linkify(body)}</div>` : ''}
          ${mediaGrid(media, eager)}
          <a class="open" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer">在 X 打开</a>
          ${tgAnchor(it.tg_url)}
        </div>`);
    }
    const reddit = parseReddit(it.u);
    if (reddit) {
      const sub = reddit.sub ? `r/${reddit.sub}` : 'Reddit';
      const author = it.a ? `u/${it.a}` : '';
      const when = timeLabel(it.t);
      const title = it.s || it.u;
      const body = (it.tx || '').trim();
      const showBody = body && body !== title;
      return cardShell(it, 'reddit', `
        <div class="reddit custom-card">
          <div class="tweet-h">
            <div class="avatar reddit-mark" aria-hidden="true">R</div>
            <div class="who">
              <span class="name">${esc(sub)}</span>
              ${author ? `<span class="handle">${esc(author)}</span>` : ''}
              ${when ? `<span class="when">· ${esc(when)}</span>` : ''}
            </div>
          </div>
          <h2 class="reddit-title">${esc(title)}</h2>
          ${showBody ? `<div class="tweet-body">${linkify(body)}</div>` : ''}
          ${mediaGrid(media, eager)}
          <a class="open" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer">在 Reddit 打开</a>
          ${tgAnchor(it.tg_url)}
        </div>`);
    }
    if (it.c === 'vid' || parseYouTube(it.u)) return renderVideoCard(it, index);
    if (it.c === 'gh' || parseGitHub(it.u)) return renderGitHubCard(it, index);
    return renderArticleCard(it, index);
  }

  function youtubeThumbChain(it, id) {
    const chain = [];
    const push = (url) => {
      const src = safeSrc(url);
      if (src && !chain.includes(src)) chain.push(src);
    };
    for (const entry of parseMedia(it.m)) {
      for (const url of mediaChain(entry)) push(url);
    }
    push(`https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`);
    return chain;
  }

  function renderVideoCard(it, index) {
    const yt = parseYouTube(it.u);
    const when = timeLabel(it.t);
    const note = String(it.s || '').trim();
    const eager = index < 2;
    if (yt) {
      const channel = it.an || (it.a ? `@${it.a}` : '');
      const chain = youtubeThumbChain(it, yt.id);
      const loading = eager ? 'eager' : 'lazy';
      return cardShell(it, 'yt', `
        <div class="video yt custom-card">
          <a class="video-thumb" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer" aria-label="在 YouTube 打开"><img class="pending" src="${esc(chain[0])}" data-chain="${esc(JSON.stringify(chain))}" alt="" referrerpolicy="no-referrer" decoding="async" loading="${loading}"><span class="play" aria-hidden="true"></span></a>
          <div class="kicker">
            <span class="badge vid">视频</span>
            <span>${esc(channel || 'YouTube')}</span>
            ${when ? `<span class="when">${esc(when)}</span>` : ''}
          </div>
          <h2 class="sum-title">${esc(note || 'YouTube 视频')}</h2>
          <a class="open" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer">在 YouTube 打开</a>
          ${tgAnchor(it.tg_url)}
        </div>`);
    }
    const platform = videoPlatform(it);
    return cardShell(it, 'video', `
      <div class="video custom-card">
        <div class="kicker">
          <span class="badge vid">视频</span>
          <span>${esc(platform)}</span>
          ${when ? `<span class="when">${esc(when)}</span>` : ''}
        </div>
        ${mediaGrid(parseMedia(it.m), eager, 'hero')}
        <h2 class="sum-title">${esc(note || platform)}</h2>
        <p class="sum-url">${esc(shortUrl(it.u))}</p>
        <a class="open" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer">打开视频</a>
        ${tgAnchor(it.tg_url)}
      </div>`);
  }

  function renderGitHubCard(it, index) {
    const info = parseGitHub(it.u) || { owner: '', repo: '', kind: 'repo', number: '', path: '' };
    const heading = info.kind === 'pages'
      ? `${info.owner}.github.io`
      : (info.repo ? `${info.owner}/${info.repo}` : (info.owner || it.d || 'GitHub'));
    const when = timeLabel(it.t);
    const note = tidyGitHubNote(it.s, info);
    const path = info.path || '';
    return cardShell(it, 'gh', `
      <div class="github custom-card">
        <div class="tweet-h">
          <div class="avatar github-mark" aria-hidden="true">GH</div>
          <div class="who">
            <span class="name">${esc(heading)}</span>
            <span class="handle">${esc(githubKindLabel(info))}</span>
            ${when ? `<span class="when">· ${esc(when)}</span>` : ''}
          </div>
        </div>
        ${path ? `<p class="gh-path">${esc(path)}</p>` : ''}
        ${note ? `<div class="tweet-body gh-note">${linkify(note)}</div>` : ''}
        ${mediaGrid(parseMedia(it.m), index < 2)}
        <a class="open" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer">在 GitHub 打开</a>
        ${tgAnchor(it.tg_url)}
      </div>`);
  }

  function renderArticleCard(it, index) {
    const when = timeLabel(it.t);
    const title = String(it.s || '').trim() || it.d || it.u;
    const tx = String(it.tx || '').trim();
    const showTx = Boolean(tx && tx !== String(it.s || '').trim());
    const media = parseMedia(it.m);
    const openLabel = it.c === 'art' ? '打开原文' : '打开链接';
    return cardShell(it, 'link', `
      <div class="summary article custom-card">
        <div class="kicker">
          <span class="badge ${esc(it.c)}">${CAT[it.c] || esc(it.c)}</span>
          ${it.d ? `<span>${esc(it.d)}</span>` : ''}
          ${when ? `<span class="when">${esc(when)}</span>` : ''}
        </div>
        ${media.length ? mediaGrid(media, index < 2, media.length === 1 ? 'hero' : '') : ''}
        <h2 class="sum-title">${esc(title)}</h2>
        ${showTx ? `<div class="sum-excerpt">${linkify(tx)}</div>` : ''}
        <p class="sum-url">${esc(shortUrl(it.u))}</p>
        <a class="open" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer">${openLabel}</a>
        ${tgAnchor(it.tg_url)}
      </div>`);
  }

  function renderFeed(rows) {
    if (!rows.length) {
      el.feed.innerHTML = '<p class="empty">没有匹配</p>';
      return;
    }
    el.feed.innerHTML = rows.map((row, index) => renderCard(row, index)).join('');
    bindImages(el.feed);
  }

  function markSelected() {
    for (const node of el.list.querySelectorAll('.item')) {
      const on = Number(node.dataset.id) === state.selectedId;
      node.classList.toggle('active', on);
      node.setAttribute('aria-current', on ? 'true' : 'false');
    }
    for (const card of el.feed.querySelectorAll('.card')) {
      card.classList.toggle('selected', Number(card.dataset.id) === state.selectedId);
    }
  }

  function scrollCardIntoView() {
    const card = el.feed.querySelector(`.card[data-id="${state.selectedId}"]`);
    if (card) card.scrollIntoView({ block: 'start' });
  }

  function mountSelectedEmbed() {
    const token = ++previewToken;
    const card = el.feed.querySelector(`.card[data-id="${state.selectedId}"]`);
    if (!card) return;
    const host = card.querySelector('.embed-host');
    if (!host || host.dataset.armed === '1') return;
    host.dataset.armed = '1';
    if (card.dataset.kind === 'x') {
      const sid = statusId(card.dataset.url);
      if (sid) mountEmbed(sid, host, token, card);
    } else if (card.dataset.kind === 'reddit') {
      mountRedditEmbed(card.dataset.url, host, token, card);
    }
  }

  function revealSelectedPage() {
    const params = new URLSearchParams(location.search);
    if (params.has('p') || !state.selectedId || hidden.has(state.selectedId)) return;
    const row = all('SELECT t, id FROM items WHERE id = ?', [state.selectedId])[0];
    if (!row) return;
    const f = filters(true);
    const cmp = state.sort === 'oldest'
      ? '(t < ? OR (t = ? AND id < ?))'
      : '(t > ? OR (t = ? AND id > ?))';
    const before = all(
      `SELECT COUNT(*) AS n FROM items WHERE ${f.sql} AND ${cmp}`,
      f.params.concat([row.t, row.t, row.id])
    )[0].n;
    state.page = Math.floor(before / PAGE_SIZE) + 1;
  }

  function refresh(opts = {}) {
    if (!db) return;
    state.q = el.q.value;
    state.sort = el.sort.value === 'oldest' ? 'oldest' : 'newest';
    if (opts.resetPage) state.page = 1;
    if (opts.clearSelection) state.selectedId = 0;
    const fAll = filters(false);
    const grouped = all(`SELECT c, COUNT(*) AS n FROM items WHERE ${fAll.sql} GROUP BY c`, fAll.params);
    const counts = { all: 0, x: 0, art: 0, vid: 0, gh: 0, oth: 0 };
    for (const row of grouped) {
      counts[row.c] = row.n;
      counts.all += row.n;
    }
    const total = state.cat === 'all' ? counts.all : (counts[state.cat] || 0);
    const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE) || 1);
    const pageWas = state.page;
    if (state.page > maxPage) state.page = maxPage;
    if (state.page < 1) state.page = 1;
    state.maxPage = maxPage;
    const clamped = state.page !== pageWas;
    const f = filters(true);
    const dir = state.sort === 'oldest' ? 'ASC' : 'DESC';
    const rows = all(
      `SELECT ${ROW_SQL} FROM items WHERE ${f.sql} ORDER BY t ${dir}, id ${dir} LIMIT ? OFFSET ?`,
      f.params.concat([PAGE_SIZE, (state.page - 1) * PAGE_SIZE])
    );
    renderCats(counts);
    renderDayBar(total);
    renderAccounts();
    renderTagFilters();
    renderActiveFilters();
    const prevList = el.list.scrollTop;
    const prevFeed = el.feed.scrollTop;
    renderList(rows, total);
    renderFeed(rows);
    renderBatch();
    if (!state.selectedId) setPreviewOpen(false);
    if (opts.scrollList) {
      el.list.scrollTop = 0;
      el.feed.scrollTop = 0;
    } else {
      el.list.scrollTop = prevList;
      el.feed.scrollTop = prevFeed;
    }
    if (opts.scrollToSelection && state.selectedId) {
      requestAnimationFrame(scrollCardIntoView);
    }
    mountSelectedEmbed();
    if (opts.history === 'push') writeUrl('push');
    else if (opts.history !== 'none' || clamped) writeUrl('replace');
  }

  function setPreviewOpen(open) {
    const show = Boolean(open && isNarrow());
    document.body.classList.toggle('preview-open', show);
    for (const node of [el.header, el.toolbar, el.listPanel]) {
      if (node) node.inert = show;
    }
    if (show) {
      el.feedPanel.setAttribute('role', 'dialog');
      el.feedPanel.setAttribute('aria-modal', 'true');
    } else {
      el.feedPanel.removeAttribute('role');
      el.feedPanel.removeAttribute('aria-modal');
    }
  }

  function closePreview() {
    const top = listScroll;
    state.selectedId = 0;
    markSelected();
    setPreviewOpen(false);
    writeUrl('replace');
    if (isNarrow()) {
      const restore = () => { el.list.scrollTop = top; };
      restore();
      requestAnimationFrame(restore);
    }
  }

  function selectId(id) {
    state.selectedId = id;
    markSelected();
    mountSelectedEmbed();
    writeUrl('replace');
    if (isNarrow()) {
      listScroll = el.list.scrollTop;
      setPreviewOpen(true);
      requestAnimationFrame(() => {
        scrollCardIntoView();
        if (el.backBtn) el.backBtn.focus({ preventScroll: true });
      });
      return;
    }
    scrollCardIntoView();
  }

  function localHide(ids) {
    const ok = window.confirm(`只在这台浏览器隐藏这 ${ids.length} 条？\n不会改 GitHub 上的数据。刷新后仍然隐藏。`);
    if (!ok) return;
    for (const id of ids) hidden.add(id);
    picked.clear();
    saveHidden();
    if (hidden.has(state.selectedId)) {
      state.selectedId = 0;
      setPreviewOpen(false);
    }
    loadFacets();
    renderSub();
    refresh({ history: 'replace' });
  }

  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      let part = '';
      const end = Math.min(i + chunk, bytes.length);
      for (let j = i; j < end; j++) part += String.fromCharCode(bytes[j]);
      bin += part;
    }
    return btoa(bin);
  }

  function decodeBase64Utf8(b64) {
    const bin = atob(String(b64 || '').replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  async function gh(pathname, options = {}) {
    const token = tokenNow();
    if (!token) throw new Error('未登录');
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (options.body) headers['Content-Type'] = 'application/json';
    const res = await fetch(`https://api.github.com${pathname}`, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = { message: text.slice(0, 180) }; }
    }
    if (!res.ok) {
      const msg = data && data.message ? data.message : res.statusText;
      const err = new Error(`GitHub ${res.status}: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function readRepoText(filePath) {
    const meta = await gh(`/repos/${REPO}/contents/${filePath}?ref=master`);
    if (meta.content) return decodeBase64Utf8(meta.content);
    const token = tokenNow();
    const res = await fetch(`https://api.github.com/repos/${REPO}/git/blobs/${meta.sha}`, {
      headers: {
        Accept: 'application/vnd.github.raw',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!res.ok) throw new Error(`GitHub ${res.status}: 读不到 ${filePath}`);
    return res.text();
  }

  async function commitFiles(message, files) {
    const refData = await gh(`/repos/${REPO}/git/ref/heads/master`);
    const parentSha = refData.object.sha;
    const parent = await gh(`/repos/${REPO}/git/commits/${parentSha}`);
    const tree = [];
    for (const file of files) {
      const blob = await gh(`/repos/${REPO}/git/blobs`, {
        method: 'POST',
        body: { content: bytesToBase64(file.bytes), encoding: 'base64' },
      });
      tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const treeData = await gh(`/repos/${REPO}/git/trees`, {
      method: 'POST',
      body: { base_tree: parent.tree.sha, tree },
    });
    const commit = await gh(`/repos/${REPO}/git/commits`, {
      method: 'POST',
      body: { message, tree: treeData.sha, parents: [parentSha] },
    });
    await gh(`/repos/${REPO}/git/refs/heads/master`, {
      method: 'PATCH',
      body: { sha: commit.sha },
    });
    return commit.sha;
  }

  function replaceDb(bytes) {
    if (db) db.close();
    db = new SQLNS.Database(bytes);
    db.run('PRAGMA query_only = ON');
  }

  async function commitEdited(message, edited) {
    if (!window.BookmarkDb) throw new Error('缺少数据库构建脚本');
    const items = edited.text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
    if (!items.length) throw new Error('不能把书签全部删光');
    showPlainNotice('正在生成数据库…');
    const bytes = BookmarkDb.build(SQLNS, items);
    showPlainNotice('正在提交到 master…');
    const sha = await commitFiles(message, [
      { path: 'data/bookmarks.jsonl', bytes: new TextEncoder().encode(edited.text) },
      { path: 'bookmarks.db', bytes: new Uint8Array(bytes) },
    ]);
    replaceDb(bytes);
    return sha;
  }

  async function repoDelete(ids) {
    if (busy || !session.login) return;
    const ok = window.confirm(`从仓库 ${REPO} 的 master 删除这 ${ids.length} 条？\n会更新 data/bookmarks.jsonl 和 bookmarks.db，并推送一次提交。所有访客都会看到。`);
    if (!ok) return;
    busy = true;
    renderBatch();
    showPlainNotice('正在读取仓库…');
    try {
      const text = await readRepoText('data/bookmarks.jsonl');
      const edited = BookmarkDb.editJsonl(text, { dropIds: ids });
      if (!edited.removed.length) throw new Error('这些条目已经不在仓库里');
      const sha = await commitEdited(`删除 ${edited.removed.length} 条书签`, edited);
      rememberTrash(edited.removed);
      for (const id of ids) {
        hidden.delete(id);
        picked.delete(id);
      }
      saveHidden();
      if (ids.includes(state.selectedId)) {
        state.selectedId = 0;
        setPreviewOpen(false);
      }
      loadFacets();
      renderSub();
      refresh({ history: 'replace' });
      showCommit(sha, `已从仓库删除 ${edited.removed.length} 条`);
    } catch (err) {
      console.error(err);
      showPlainNotice(`提交失败：${err.message || '未知错误'}`);
    } finally {
      busy = false;
      renderBatch();
    }
  }

  async function repoRestore() {
    const lines = loadTrash();
    if (busy || !session.login || !lines.length) return;
    const ok = window.confirm(`把本机记住的 ${lines.length} 条已删书签写回 master？\n已经在仓库里的会跳过。提交前这是最后一次确认。`);
    if (!ok) return;
    busy = true;
    renderBatch();
    showPlainNotice('正在读取仓库…');
    try {
      const text = await readRepoText('data/bookmarks.jsonl');
      const edited = BookmarkDb.editJsonl(text, { restoreLines: lines });
      if (!edited.restored.length) throw new Error('没有可恢复的条目，可能已经在仓库里');
      const sha = await commitEdited(`恢复 ${edited.restored.length} 条书签`, edited);
      forgetTrash(edited.restored);
      loadFacets();
      renderSub();
      refresh({ history: 'replace' });
      showCommit(sha, `已恢复 ${edited.restored.length} 条`);
    } catch (err) {
      console.error(err);
      showPlainNotice(`恢复失败：${err.message || '未知错误'}`);
    } finally {
      busy = false;
      renderBatch();
    }
  }

  async function login(raw) {
    const clean = String(raw || '').trim();
    if (!clean || clean.length < 20) throw new Error('请粘贴 Fine-grained PAT');
    localStorage.setItem(PAT_KEY, clean);
    try {
      const user = await gh('/user');
      const repo = await gh(`/repos/${REPO}`);
      const owner = repo.owner && repo.owner.login;
      if (!owner || user.login !== owner) {
        throw new Error(`这个令牌属于 ${user.login}，不是仓库所有者 ${owner || '未知'}`);
      }
      if (!repo.permissions || repo.permissions.push !== true) {
        throw new Error('令牌不能写这个仓库。请把 Contents 设为 Read and write。');
      }
      session.login = user.login;
      session.authError = '';
    } catch (err) {
      localStorage.removeItem(PAT_KEY);
      session.login = '';
      throw err;
    }
  }

  async function restoreSession() {
    if (!tokenNow()) return;
    try {
      const user = await gh('/user');
      const repo = await gh(`/repos/${REPO}`);
      const owner = repo.owner && repo.owner.login;
      if (!owner || user.login !== owner || !repo.permissions || repo.permissions.push !== true) {
        throw new Error('令牌权限不够');
      }
      session.login = user.login;
      session.authError = '';
    } catch (err) {
      if (err.status === 401) localStorage.removeItem(PAT_KEY);
      session.login = '';
      session.authError = '令牌未通过核对，删除只保存在本机';
    }
  }

  el.q.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => refresh({ resetPage: true, clearSelection: true, scrollList: true }), 120);
  });
  el.sort.addEventListener('change', () => refresh({ resetPage: true, clearSelection: true, scrollList: true }));
  el.cats.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-c]');
    if (!btn) return;
    state.cat = btn.dataset.c || 'all';
    if (state.cat !== 'x' && state.cat !== 'all') state.account = '';
    refresh({ resetPage: true, clearSelection: true, scrollList: true });
  });
  el.accounts.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-a]');
    if (!btn) return;
    state.account = btn.dataset.a || '';
    if (state.account && state.cat === 'all') state.cat = 'x';
    refresh({ resetPage: true, clearSelection: true, scrollList: true });
  });
  el.tagFilters.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tg]');
    if (!btn) return;
    state.tag = btn.dataset.tg || '';
    refresh({ resetPage: true, clearSelection: true, scrollList: true });
  });
  el.activeFilters.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clear]');
    if (!btn) return;
    if (btn.dataset.clear === 'account') state.account = '';
    if (btn.dataset.clear === 'tag') state.tag = '';
    refresh({ resetPage: true, clearSelection: true, scrollList: true });
  });
  el.dayToggle.addEventListener('click', () => setDay(state.day ? '' : 'latest'));
  el.dayLatest.addEventListener('click', () => setDay('latest'));
  el.dayPrev.addEventListener('click', () => {
    const day = activeDay();
    const older = days.find((d) => d < day);
    if (older) setDay(older);
  });
  el.dayNext.addEventListener('click', () => {
    const day = activeDay();
    const newer = [...days].reverse().find((d) => d > day);
    if (newer) setDay(newer);
  });
  el.dayInput.addEventListener('change', () => {
    const v = el.dayInput.value;
    if (DAY_RE.test(v)) setDay(v === days[0] ? 'latest' : v);
  });

  function jumpPage(raw) {
    const max = state.maxPage || 1;
    let n = parseInt(String(raw).trim(), 10);
    if (!Number.isFinite(n)) n = state.page;
    n = Math.min(max, Math.max(1, n));
    el.pageInput.value = String(n);
    if (n === state.page) return;
    state.page = n;
    refresh({ scrollList: true, history: 'push' });
  }
  el.prevBtn.addEventListener('click', () => {
    if (state.page <= 1) return;
    jumpPage(state.page - 1);
  });
  el.nextBtn.addEventListener('click', () => jumpPage(state.page + 1));
  el.pageForm.addEventListener('submit', (e) => {
    e.preventDefault();
    jumpPage(el.pageInput.value);
  });
  el.list.addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const item = e.target.closest('.item');
    if (!item) return;
    const id = Number(item.dataset.id);
    if (e.target.classList.contains('pick')) {
      if (e.target.checked) picked.add(id);
      else picked.delete(id);
      renderBatch();
      return;
    }
    if (state.selectMode) {
      if (picked.has(id)) picked.delete(id);
      else picked.add(id);
      const box = item.querySelector('.pick');
      if (box) box.checked = picked.has(id);
      renderBatch();
      return;
    }
    selectId(id);
  });
  el.list.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('a, input, button')) return;
    const item = e.target.closest('.item');
    if (!item) return;
    e.preventDefault();
    item.click();
  });
  el.feed.addEventListener('click', (e) => {
    if (e.target.closest('a, button, input')) return;
    const card = e.target.closest('.card');
    if (!card) return;
    const id = Number(card.dataset.id);
    if (state.selectedId === id) return;
    state.selectedId = id;
    markSelected();
    mountSelectedEmbed();
    writeUrl('replace');
  });
  el.selectModeBtn.addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) picked.clear();
    refresh({ history: 'none' });
  });
  el.selectPageBtn.addEventListener('click', () => {
    for (const node of el.list.querySelectorAll('.item')) picked.add(Number(node.dataset.id));
    refresh({ history: 'none' });
  });
  el.clearPickBtn.addEventListener('click', () => {
    picked.clear();
    refresh({ history: 'none' });
  });
  el.deleteBtn.addEventListener('click', () => {
    const ids = [...picked];
    if (!ids.length || busy) return;
    if (session.login) repoDelete(ids);
    else localHide(ids);
  });
  el.localHideBtn.addEventListener('click', () => {
    const ids = [...picked];
    if (!ids.length || busy) return;
    localHide(ids);
  });
  el.restoreLocalBtn.addEventListener('click', () => {
    if (!hidden.size) return;
    const ok = window.confirm(`恢复本机隐藏的 ${hidden.size} 条？\n只影响这个浏览器，不会改仓库。`);
    if (!ok) return;
    hidden.clear();
    saveHidden();
    loadFacets();
    renderSub();
    refresh({ history: 'replace' });
  });
  el.restoreRepoBtn.addEventListener('click', () => repoRestore());
  el.exportBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ hidden: [...hidden] }, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'byaku-hidden.json';
    link.click();
    URL.revokeObjectURL(link.href);
  });
  el.showTg.addEventListener('change', () => {
    state.showTg = el.showTg.checked;
    localStorage.setItem(TG_KEY, state.showTg ? '1' : '0');
    refresh({ history: 'none' });
  });
  el.clearBtn.addEventListener('click', () => {
    state.cat = 'all';
    state.account = '';
    state.tag = '';
    state.day = '';
    state.sort = 'newest';
    el.q.value = '';
    el.sort.value = 'newest';
    refresh({ resetPage: true, clearSelection: true, scrollList: true });
  });
  el.backBtn.addEventListener('click', () => closePreview());
  el.adminBtn.addEventListener('click', () => {
    el.patInput.value = '';
    el.adminMsg.textContent = session.login
      ? `已登录 ${session.login}。令牌在本机 localStorage，退出会删除。`
      : '未登录。批量删除只隐藏在这台浏览器。';
    el.adminDialog.showModal();
  });
  el.adminClose.addEventListener('click', () => el.adminDialog.close());
  el.logoutBtn.addEventListener('click', () => {
    localStorage.removeItem(PAT_KEY);
    session.login = '';
    session.authError = '';
    el.patInput.value = '';
    el.adminMsg.textContent = '已退出。本机令牌已删除。GitHub 上的令牌还在，可以到设置里撤销。';
    renderSub();
    renderBatch();
  });
  el.adminForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.loginBtn.disabled = true;
    el.adminMsg.textContent = '正在核对令牌…';
    try {
      await login(el.patInput.value);
      el.patInput.value = '';
      el.adminMsg.textContent = `已登录 ${session.login}。之后「从仓库删除」会提交到 master。`;
      renderSub();
      renderBatch();
    } catch (err) {
      el.adminMsg.textContent = err.message || '登录失败';
    } finally {
      el.loginBtn.disabled = false;
    }
  });

  let swipe = null;
  el.feedPanel.addEventListener('touchstart', (e) => {
    if (!document.body.classList.contains('preview-open') || e.touches.length !== 1) {
      swipe = null;
      return;
    }
    swipe = { x: e.touches[0].clientX, y: e.touches[0].clientY, block: false };
  }, { passive: true });
  el.feedPanel.addEventListener('touchmove', (e) => {
    if (!swipe || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - swipe.x;
    const dy = e.touches[0].clientY - swipe.y;
    if (dx > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      swipe.block = true;
      e.preventDefault();
    }
  }, { passive: false });
  el.feedPanel.addEventListener('touchend', (e) => {
    if (!swipe || !e.changedTouches.length) return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - swipe.x;
    const dy = touch.clientY - swipe.y;
    const block = swipe.block;
    swipe = null;
    if (block && dx > 72 && Math.abs(dx) > Math.abs(dy) * 1.4) closePreview();
  }, { passive: true });
  narrowMq.addEventListener('change', () => {
    if (!isNarrow()) setPreviewOpen(false);
    else if (state.selectedId) {
      listScroll = el.list.scrollTop;
      setPreviewOpen(true);
      requestAnimationFrame(scrollCardIntoView);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || el.adminDialog.open) return;
    if (isNarrow() && document.body.classList.contains('preview-open')) closePreview();
    else if (state.selectedId) {
      state.selectedId = 0;
      markSelected();
      writeUrl('replace');
    }
  });
  window.addEventListener('popstate', () => {
    applyUrl();
    refresh({ scrollList: true, history: 'none', scrollToSelection: true });
    if (state.selectedId && isNarrow()) setPreviewOpen(true);
  });

  async function init() {
    const sqlReady = initSqlJs({ locateFile: (file) => `vendor/sql.js/${file}` });
    const bufReady = fetch('bookmarks.db').then((res) => {
      if (!res.ok) throw new Error('db ' + res.status);
      return res.arrayBuffer();
    });
    const [SQL, buf] = await Promise.all([sqlReady, bufReady]);
    SQLNS = SQL;
    db = new SQL.Database(new Uint8Array(buf));
    db.run('PRAGMA query_only = ON');
    loadHidden();
    loadDays();
    state.showTg = localStorage.getItem(TG_KEY) === '1';
    el.showTg.checked = state.showTg;
    applyUrl();
    await restoreSession();
    revealSelectedPage();
    renderSub();
    loadFacets();
    refresh({ scrollList: true, history: 'none', scrollToSelection: Boolean(state.selectedId) });
    if (state.selectedId && isNarrow()) {
      setPreviewOpen(true);
      requestAnimationFrame(scrollCardIntoView);
    }
  }

  init().catch((err) => {
    console.error(err);
    el.resultInfo.textContent = '加载失败';
    el.list.innerHTML = '<p class="empty">加载失败</p>';
    el.feed.innerHTML = '<p class="empty">加载失败</p>';
  });
})();
