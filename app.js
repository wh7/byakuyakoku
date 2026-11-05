(function () {
  const PAGE_SIZE = 40;
  const CAT = { all: '全部', x: 'X', art: '文章', vid: '视频', gh: 'GitHub', oth: '其他' };
  const CAT_ORDER = ['all', 'x', 'art', 'vid', 'gh', 'oth'];
  const AVATAR_COLORS = ['#1d9bf0', '#5b6ee1', '#d15b8a', '#c47d12', '#1f8a5b', '#7a6a58'];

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
  };

  const el = {
    q: document.getElementById('q'),
    sort: document.getElementById('sort'),
    cats: document.getElementById('cats'),
    accounts: document.getElementById('accounts'),
    tagFilters: document.getElementById('tagFilters'),
    list: document.getElementById('list'),
    resultInfo: document.getElementById('resultInfo'),
    pageInfo: document.getElementById('pageInfo'),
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
    exportBtn: document.getElementById('exportBtn'),
    pickInfo: document.getElementById('pickInfo'),
    preview: document.getElementById('preview'),
    previewBody: document.getElementById('previewBody'),
    backBtn: document.getElementById('backBtn'),
    clearBtn: document.getElementById('clearBtn'),
    sub: document.getElementById('sub'),
  };

  let db = null;
  let topAccounts = [];
  let topTags = [];
  let previewToken = 0;
  let widgetsPromise = null;
  let qTimer = 0;
  let listScroll = 0;
  const narrowMq = window.matchMedia('(max-width: 899px)');
  const HIDDEN_KEY = 'byaku.hidden';
  const TG_KEY = 'byaku.showTg';
  const hidden = new Set();
  const picked = new Set();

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
      if (u.searchParams.get('name') !== 'small') return raw;
      u.searchParams.set('name', name);
      return u.toString();
    } catch {
      return raw;
    }
  }

  function parseMedia(raw) {
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter((u) => typeof u === 'string' && u) : [];
    } catch {
      return [];
    }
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

  function tgAnchor(url) {
    if (!state.showTg || !url) return '';
    return `<a class="tg-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Telegram 原消息</a>`;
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
    if (state.page > 1) url.searchParams.set('p', String(state.page));
    if (state.selectedId) url.searchParams.set('id', String(state.selectedId));
    const next = `${url.pathname}${url.search}`;
    const cur = `${location.pathname}${location.search}`;
    if (next === cur) return;
    history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', next);
  }

  function renderBatch() {
    const on = state.selectMode;
    el.selectModeBtn.classList.toggle('active', on);
    el.selectModeBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    el.selectModeBtn.textContent = on ? '完成' : '多选';
    el.selectPageBtn.hidden = !on;
    el.clearPickBtn.hidden = !on;
    el.deleteBtn.hidden = !on;
    el.deleteBtn.disabled = picked.size === 0;
    el.exportBtn.hidden = hidden.size === 0;
    const bits = [];
    if (on) bits.push(`已选 ${picked.size}`);
    if (hidden.size) bits.push(`本机已隐藏 ${hidden.size}`);
    el.pickInfo.textContent = bits.join(' · ');
  }

  function loadFacets() {
    const hide = hiddenClause();
    const where = hide ? ` AND ${hide}` : '';
    topAccounts = all(
      `SELECT a, COUNT(*) AS n FROM items WHERE c = 'x' AND a != ''${where} GROUP BY a ORDER BY n DESC, a LIMIT 24`
    );
    topTags = all(
      `SELECT tag, COUNT(*) AS n FROM item_tags ${hide ? `WHERE item_id NOT IN (${[...hidden].filter((n) => Number.isInteger(n) && n > 0).join(',')})` : ''} GROUP BY tag ORDER BY n DESC, tag LIMIT 36`
    );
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
    if (row.s) return row.s;
    if (row.a) return `@${row.a}`;
    return row.u;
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
    el.accounts.hidden = !show;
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
    el.tagFilters.hidden = false;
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

  function renderList(rows, total, maxPage) {
    el.resultInfo.textContent = `${total} 条`;
    el.pageInfo.textContent = `${state.page} / ${maxPage}`;
    el.pageMax.textContent = `/ ${maxPage}`;
    el.pageInput.value = String(state.page);
    el.pageInput.max = String(maxPage);
    el.prevBtn.disabled = state.page <= 1;
    el.nextBtn.disabled = state.page >= maxPage;
    if (!rows.length) {
      el.list.innerHTML = '<p class="empty">没有匹配</p>';
      return;
    }
    el.list.innerHTML = rows.map((row) => {
      const active = row.id === state.selectedId ? ' active' : '';
      const bits = [];
      if (row.d) bits.push(esc(row.d));
      if (row.a) bits.push(`${parseReddit(row.u) ? 'u/' : '@'}${esc(row.a)}`);
      if (row.has_m) bits.push('图');
      const title = listTitle(row);
      const pick = state.selectMode
        ? `<input class="pick" type="checkbox" aria-label="选择" ${picked.has(row.id) ? 'checked' : ''}>`
        : '';
      const tg = state.showTg && row.tg_url ? `<span>${tgAnchor(row.tg_url, false)}</span>` : '';
      return `<div class="item${active}${state.selectMode ? ' selecting' : ''}" role="option" tabindex="0" data-id="${row.id}" aria-selected="${row.id === state.selectedId}">
        ${pick}
        <span class="badge ${esc(row.c)}">${CAT[row.c] || esc(row.c)}</span>
        <span>
          <span class="title">${esc(title)}</span>
          <span class="meta">${bits.map((b) => `<span>${b}</span>`).join('')}${tg}</span>
        </span>
        <span class="date">${esc((row.t || '').slice(0, 10))}</span>
      </div>`;
    }).join('');
  }

  function mediaGrid(urls) {
    if (!urls.length) return '';
    const n = urls.length;
    const cells = urls.map((raw) => {
      const src = withName(raw, 'large');
      const href = withName(raw, 'orig');
      return `<a class="cell" href="${esc(href)}" target="_blank" rel="noopener noreferrer" aria-label="查看大图"><img src="${esc(src)}" data-raw="${esc(raw)}" alt="" referrerpolicy="no-referrer" decoding="async"></a>`;
    }).join('');
    return `<div class="media n${n}">${cells}</div>`;
  }

  function fitSingle(img) {
    const cell = img.parentElement;
    if (!cell || !cell.parentElement || !cell.parentElement.classList.contains('n1')) return;
    if (!img.naturalWidth || !img.naturalHeight) return;
    cell.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
  }

  function bindImages(root) {
    for (const img of root.querySelectorAll('img')) {
      img.addEventListener('load', () => fitSingle(img));
      if (img.complete) fitSingle(img);
      img.addEventListener('error', () => {
        const original = img.getAttribute('data-raw');
        if (original && img.dataset.tried !== '1' && img.src !== original) {
          img.dataset.tried = '1';
          img.src = original;
          return;
        }
        img.classList.add('broken');
        if (img.parentElement) img.parentElement.classList.add('failed');
      });
    }
  }

  function mountRedditEmbed(pageUrl, host, token) {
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
      const custom = document.getElementById('customCard');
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

  async function mountEmbed(status, host, token) {
    let tw;
    try {
      tw = await loadWidgets();
    } catch {
      return;
    }
    if (token !== previewToken || !tw || !tw.widgets) return;
    let card = null;
    try {
      card = await tw.widgets.createTweet(status, host, {
        theme: 'light',
        dnt: true,
        conversation: 'none',
        align: 'center',
      });
    } catch {
      return;
    }
    if (card) await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (token !== previewToken) {
      host.replaceChildren();
      return;
    }
    const height = Math.max(card ? card.offsetHeight : 0, host.offsetHeight);
    if (card && height > 24) {
      const custom = document.getElementById('customCard');
      if (custom) custom.hidden = true;
      return;
    }
    if (!host.querySelector('iframe')) host.replaceChildren();
  }

  function renderPreview(id) {
    const token = ++previewToken;
    if (!id || hidden.has(id)) {
      el.previewBody.innerHTML = '<p class="empty">选择一条</p>';
      return;
    }
    const it = all(
      'SELECT id, u, c, d, t, s, a, an, tx, m, tg_url FROM items WHERE id = ?',
      [id]
    )[0];
    if (!it) {
      el.previewBody.innerHTML = '<p class="empty">选择一条</p>';
      return;
    }
    const media = parseMedia(it.m);
    if (it.c === 'x') {
      const handle = it.a ? `@${it.a}` : '';
      const name = it.an || handle || 'X';
      const mark = initials(it.an, it.a);
      const when = timeLabel(it.t);
      const body = it.tx || it.s || '';
      el.previewBody.innerHTML = `
        <div class="embed-host" id="embedHost"></div>
        <article class="tweet" id="customCard">
          <div class="tweet-h">
            <div class="avatar" style="background:${avatarColor(it.a || name)}" aria-hidden="true">${esc(mark)}</div>
            <div class="who">
              <span class="name">${esc(name)}</span>
              ${handle ? `<span class="handle">${esc(handle)}</span>` : ''}
              ${when ? `<span class="when">· ${esc(when)}</span>` : ''}
            </div>
          </div>
          ${body ? `<div class="tweet-body">${linkify(body)}</div>` : ''}
          ${mediaGrid(media)}
          <a class="open" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer">在 X 打开</a>
          ${tgAnchor(it.tg_url, true)}
        </article>`;
      bindImages(el.previewBody);
      const sid = statusId(it.u);
      if (sid) mountEmbed(sid, document.getElementById('embedHost'), token);
      return;
    }
    const reddit = parseReddit(it.u);
    if (reddit) {
      const sub = reddit.sub ? `r/${reddit.sub}` : 'Reddit';
      const author = it.a ? `u/${it.a}` : '';
      const when = timeLabel(it.t);
      const title = it.s || it.u;
      const body = (it.tx || '').trim();
      const showBody = body && body !== title;
      el.previewBody.innerHTML = `
        <div class="embed-host" id="embedHost"></div>
        <article class="reddit" id="customCard">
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
          ${mediaGrid(media)}
          <a class="open" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer">在 Reddit 打开</a>
          ${tgAnchor(it.tg_url, true)}
        </article>`;
      bindImages(el.previewBody);
      mountRedditEmbed(it.u, document.getElementById('embedHost'), token);
      return;
    }
    const title = it.s || it.u;
    el.previewBody.innerHTML = `
      <article class="summary">
        <div class="kicker">
          <span class="badge ${esc(it.c)}">${CAT[it.c] || esc(it.c)}</span>
          ${it.d ? `<span>${esc(it.d)}</span>` : ''}
          ${it.t ? `<span class="when">${esc(it.t.replace('T', ' ').slice(0, 16))}</span>` : ''}
        </div>
        <h2 class="sum-title">${esc(title)}</h2>
        ${mediaGrid(media)}
        <a class="open" href="${esc(it.u)}" target="_blank" rel="noopener noreferrer">打开链接</a>
        ${tgAnchor(it.tg_url, true)}
      </article>`;
    bindImages(el.previewBody);
  }

  function refresh(opts = {}) {
    if (!db) return;
    state.q = el.q.value;
    state.sort = el.sort.value === 'oldest' ? 'oldest' : 'newest';
    if (opts.resetPage) state.page = 1;
    if (opts.clearSelection) state.selectedId = 0;
    const grouped = all(
      `SELECT c, COUNT(*) AS n FROM items WHERE ${filters(false).sql} GROUP BY c`,
      filters(false).params
    );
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
      `SELECT id, u, c, d, t, s, a, tg_url,
        CASE WHEN m IS NOT NULL AND m != '' AND m != '[]' THEN 1 ELSE 0 END AS has_m
       FROM items WHERE ${f.sql}
       ORDER BY t ${dir}, id ${dir}
       LIMIT ? OFFSET ?`,
      f.params.concat([PAGE_SIZE, (state.page - 1) * PAGE_SIZE])
    );
    renderCats(counts);
    renderAccounts();
    renderTagFilters();
    const prevScroll = el.list.scrollTop;
    renderList(rows, total, maxPage);
    renderBatch();
    if (!opts.keepPreview) renderPreview(state.selectedId);
    if (!state.selectedId) setPreviewOpen(false);
    if (opts.scrollList) el.list.scrollTop = 0;
    else el.list.scrollTop = prevScroll;
    if (opts.history === 'push') writeUrl('push');
    else if (opts.history !== 'none' || clamped) writeUrl('replace');
  }

  function setPreviewOpen(open) {
    document.body.classList.toggle('preview-open', open);
    const covered = [document.querySelector('.header'), document.querySelector('.toolbar'), document.querySelector('.list-panel')];
    for (const node of covered) {
      if (node) node.inert = open;
    }
    if (open) {
      el.preview.setAttribute('role', 'dialog');
      el.preview.setAttribute('aria-modal', 'true');
    } else {
      el.preview.removeAttribute('role');
      el.preview.removeAttribute('aria-modal');
    }
  }

  function closePreview() {
    const top = listScroll;
    state.selectedId = 0;
    markSelected();
    renderPreview(0);
    setPreviewOpen(false);
    writeUrl('replace');
    if (isNarrow()) {
      const restore = () => { el.list.scrollTop = top; };
      restore();
      requestAnimationFrame(restore);
    }
  }

  function markSelected() {
    for (const node of el.list.querySelectorAll('.item')) {
      const on = Number(node.dataset.id) === state.selectedId;
      node.classList.toggle('active', on);
      node.setAttribute('aria-selected', on ? 'true' : 'false');
    }
  }

  function selectId(id) {
    if (isNarrow()) {
      listScroll = el.list.scrollTop;
      state.selectedId = id;
      markSelected();
      renderPreview(state.selectedId);
      setPreviewOpen(true);
      if (el.backBtn) el.backBtn.focus({ preventScroll: true });
      writeUrl('replace');
      return;
    }
    state.selectedId = state.selectedId === id ? 0 : id;
    markSelected();
    renderPreview(state.selectedId);
    writeUrl('replace');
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
  function jumpPage(raw) {
    const max = state.maxPage || 1;
    let n = parseInt(String(raw).trim(), 10);
    if (!Number.isFinite(n)) n = state.page;
    n = Math.min(max, Math.max(1, n));
    el.pageInput.value = String(n);
    if (n === state.page) return;
    state.page = n;
    refresh({ scrollList: true, keepPreview: true, history: 'push' });
  }
  el.prevBtn.addEventListener('click', () => {
    if (state.page <= 1) return;
    jumpPage(state.page - 1);
  });
  el.nextBtn.addEventListener('click', () => {
    jumpPage(state.page + 1);
  });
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
  el.selectModeBtn.addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) picked.clear();
    refresh({ keepPreview: true, history: 'none' });
  });
  el.selectPageBtn.addEventListener('click', () => {
    for (const node of el.list.querySelectorAll('.item')) picked.add(Number(node.dataset.id));
    refresh({ keepPreview: true, history: 'none' });
  });
  el.clearPickBtn.addEventListener('click', () => {
    picked.clear();
    refresh({ keepPreview: true, history: 'none' });
  });
  el.deleteBtn.addEventListener('click', () => {
    const ids = [...picked];
    if (!ids.length) return;
    const ok = window.confirm(`从本机隐藏这 ${ids.length} 条书签？\n只保存在这个浏览器里，不会同步到服务器。刷新后仍然隐藏。`);
    if (!ok) return;
    for (const id of ids) hidden.add(id);
    picked.clear();
    saveHidden();
    if (hidden.has(state.selectedId)) {
      state.selectedId = 0;
      setPreviewOpen(false);
    }
    loadFacets();
    const visible = all(`SELECT COUNT(*) AS n FROM items WHERE ${hiddenClause() || '1=1'}`)[0].n;
    el.sub.textContent = `${visible} 条`;
    refresh({ scrollList: false, history: 'replace' });
  });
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
    refresh({ keepPreview: false, history: 'none' });
  });
  el.clearBtn.addEventListener('click', () => {
    state.cat = 'all';
    state.account = '';
    state.tag = '';
    state.sort = 'newest';
    el.q.value = '';
    el.sort.value = 'newest';
    refresh({ resetPage: true, clearSelection: true, scrollList: true });
  });
  el.backBtn.addEventListener('click', () => closePreview());
  let swipe = null;
  el.preview.addEventListener('touchstart', (e) => {
    if (!document.body.classList.contains('preview-open') || e.touches.length !== 1) {
      swipe = null;
      return;
    }
    swipe = { x: e.touches[0].clientX, y: e.touches[0].clientY, block: false };
  }, { passive: true });
  el.preview.addEventListener('touchmove', (e) => {
    if (!swipe || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - swipe.x;
    const dy = e.touches[0].clientY - swipe.y;
    if (dx > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      swipe.block = true;
      e.preventDefault();
    }
  }, { passive: false });
  el.preview.addEventListener('touchend', (e) => {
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
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (state.selectedId || document.body.classList.contains('preview-open'))) {
      closePreview();
    }
  });

  window.addEventListener('popstate', () => {
    applyUrl();
    refresh({ scrollList: true, history: 'none' });
    if (state.selectedId && isNarrow()) setPreviewOpen(true);
  });

  async function init() {
    const sqlReady = initSqlJs({ locateFile: (file) => `vendor/sql.js/${file}` });
    const bufReady = fetch('bookmarks.db').then((res) => {
      if (!res.ok) throw new Error('db ' + res.status);
      return res.arrayBuffer();
    });
    const [SQL, buf] = await Promise.all([sqlReady, bufReady]);
    db = new SQL.Database(new Uint8Array(buf));
    db.run('PRAGMA query_only = ON');
    loadHidden();
    state.showTg = localStorage.getItem(TG_KEY) === '1';
    el.showTg.checked = state.showTg;
    applyUrl();
    const visible = all(`SELECT COUNT(*) AS n FROM items WHERE ${hiddenClause() || '1=1'}`)[0].n;
    el.sub.textContent = `${visible} 条`;
    loadFacets();
    refresh({ scrollList: true, history: 'none' });
    if (state.selectedId && isNarrow()) setPreviewOpen(true);
  }

  init().catch((err) => {
    console.error(err);
    el.resultInfo.textContent = '加载失败';
    el.list.innerHTML = '<p class="empty">加载失败</p>';
  });
})();
