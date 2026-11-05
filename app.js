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
    pagerLabel: document.getElementById('pagerLabel'),
    prevBtn: document.getElementById('prevBtn'),
    nextBtn: document.getElementById('nextBtn'),
    preview: document.getElementById('preview'),
    previewBody: document.getElementById('previewBody'),
    clearBtn: document.getElementById('clearBtn'),
    sub: document.getElementById('sub'),
  };

  let db = null;
  let topAccounts = [];
  let topTags = [];
  let previewToken = 0;
  let widgetsPromise = null;
  let qTimer = 0;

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
      )`);
      params.push(p, p, p, p, p, p, pAcc, p);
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
    el.pagerLabel.textContent = `${state.page} / ${maxPage}`;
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
      if (row.a) bits.push(`@${esc(row.a)}`);
      if (row.has_m) bits.push('图');
      const title = listTitle(row);
      return `<button type="button" class="item${active}" role="option" data-id="${row.id}" aria-selected="${row.id === state.selectedId}">
        <span class="badge ${esc(row.c)}">${CAT[row.c] || esc(row.c)}</span>
        <span>
          <span class="title">${esc(title)}</span>
          <span class="meta">${bits.map((b) => `<span>${b}</span>`).join('')}</span>
        </span>
        <span class="date">${esc((row.t || '').slice(0, 10))}</span>
      </button>`;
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
    if (!id) {
      el.previewBody.innerHTML = '<p class="empty">选择一条</p>';
      return;
    }
    const it = all(
      'SELECT id, u, c, d, t, s, a, an, tx, m FROM items WHERE id = ?',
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
        </article>`;
      bindImages(el.previewBody);
      const sid = statusId(it.u);
      if (sid) mountEmbed(sid, document.getElementById('embedHost'), token);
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
    if (state.page > maxPage) state.page = maxPage;
    if (state.page < 1) state.page = 1;
    const f = filters(true);
    const dir = state.sort === 'oldest' ? 'ASC' : 'DESC';
    const rows = all(
      `SELECT id, u, c, d, t, s, a,
        CASE WHEN m IS NOT NULL AND m != '' AND m != '[]' THEN 1 ELSE 0 END AS has_m
       FROM items WHERE ${f.sql}
       ORDER BY t ${dir}, id ${dir}
       LIMIT ? OFFSET ?`,
      f.params.concat([PAGE_SIZE, (state.page - 1) * PAGE_SIZE])
    );
    renderCats(counts);
    renderAccounts();
    renderTagFilters();
    renderList(rows, total, maxPage);
    if (!opts.keepPreview) renderPreview(state.selectedId);
    if (opts.scrollList) el.list.scrollTop = 0;
  }

  function markSelected() {
    for (const node of el.list.querySelectorAll('.item')) {
      const on = Number(node.dataset.id) === state.selectedId;
      node.classList.toggle('active', on);
      node.setAttribute('aria-selected', on ? 'true' : 'false');
    }
  }

  function selectId(id) {
    state.selectedId = state.selectedId === id ? 0 : id;
    markSelected();
    renderPreview(state.selectedId);
    if (state.selectedId && window.matchMedia('(max-width: 860px)').matches) {
      el.preview.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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
  el.prevBtn.addEventListener('click', () => {
    if (state.page <= 1) return;
    state.page -= 1;
    refresh({ scrollList: true, keepPreview: true });
  });
  el.nextBtn.addEventListener('click', () => {
    state.page += 1;
    refresh({ scrollList: true, keepPreview: true });
  });
  el.list.addEventListener('click', (e) => {
    const item = e.target.closest('.item');
    if (!item) return;
    selectId(Number(item.dataset.id));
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
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.selectedId) {
      state.selectedId = 0;
      markSelected();
      renderPreview(0);
    }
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
    const total = all('SELECT COUNT(*) AS n FROM items')[0].n;
    el.sub.textContent = `${total} 条`;
    topAccounts = all(
      "SELECT a, COUNT(*) AS n FROM items WHERE a != '' GROUP BY a ORDER BY n DESC, a LIMIT 24"
    );
    topTags = all(
      'SELECT tag, COUNT(*) AS n FROM item_tags GROUP BY tag ORDER BY n DESC, tag LIMIT 36'
    );
    refresh({ scrollList: true });
  }

  init().catch((err) => {
    console.error(err);
    el.resultInfo.textContent = '加载失败';
    el.list.innerHTML = '<p class="empty">加载失败</p>';
  });
})();
