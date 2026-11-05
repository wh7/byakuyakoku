/**
 * Fill Reddit bookmark rows in bookmarks.db with public post metadata.
 *
 * Reddit's .json API answers 403 from many hosts. This uses Arctic Shift's
 * id lookup (real archived title, selftext, and image URLs) and, for ids
 * the archive does not have, Reddit oEmbed (title and author only).
 * Failures are skipped. Nothing is invented.
 *
 *   node scripts/enrich_reddit.mjs
 */
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemFromSqlRow, jsonlPath, writeItems } from './jsonl.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const initSqlJs = require(path.join(root, 'vendor/sql.js/sql-wasm.js'));
const dbPath = path.join(root, 'bookmarks.db');
const UA = 'byakuyakoku/1.0 (bookmark preview; +https://wh7.github.io/byakuyakoku/)';
const ARCHIVE = 'https://arctic-shift.photon-reddit.com/api';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function cleanTitle(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^\[(deleted|removed|deleted by user)\]$/i.test(text)) return '';
  return text;
}

function cleanAuthor(value) {
  const text = String(value || '').trim().replace(/^\/?u\//i, '');
  if (!text || /^\[(deleted|removed)\]$/i.test(text)) return '';
  return text;
}

function cleanBody(value) {
  const text = String(value || '').replace(/\r\n/g, '\n').trim();
  if (!text || text === '[removed]' || text === '[deleted]') return '';
  return text;
}

function unescapeUrl(value) {
  return String(value || '').replace(/&amp;/g, '&').trim();
}

function imageNameFromUrl(value) {
  const match = unescapeUrl(value).match(/\/([^/?#]+\.(?:jpe?g|png|gif|webp))(?:$|\?)/i);
  if (!match) return '';
  return match[1].replace(/\.jpeg$/i, '.jpg');
}

function fromMediaMeta(meta) {
  if (!meta || typeof meta !== 'object' || meta.status === 'failed') return '';
  if (meta.e && meta.e !== 'Image' && meta.e !== 'AnimatedImage') return '';
  const source = meta.s || {};
  const name = imageNameFromUrl(source.u || source.gif || '');
  if (!name) return '';
  return `https://i.redd.it/${name}`;
}

function pushImage(out, value) {
  const url = unescapeUrl(value);
  if (!/^https?:\/\//i.test(url)) return;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  const host = parsed.hostname.toLowerCase();
  const redditHost = host === 'redd.it'
    || host.endsWith('.redd.it')
    || host.endsWith('.redditmedia.com');
  const key = redditHost ? `${parsed.origin}${parsed.pathname}` : url;
  if (out.some((item) => item.key === key)) return;
  const direct = host === 'i.redd.it' || host === 'i.imgur.com';
  out.push({ key, url: direct ? `${parsed.origin}${parsed.pathname}` : url });
}

function isDirectImage(value) {
  const url = unescapeUrl(value);
  return /\.(jpe?g|png|gif|webp)(\?|$)/i.test(url)
    || /i\.redd\.it\//i.test(url)
    || /i\.imgur\.com\//i.test(url);
}

function postImages(post) {
  const out = [];
  const pageUrl = unescapeUrl(post.url || '');
  if (isDirectImage(pageUrl)) pushImage(out, pageUrl);

  const meta = post.media_metadata && typeof post.media_metadata === 'object' ? post.media_metadata : null;
  const items = post.gallery_data && Array.isArray(post.gallery_data.items) ? post.gallery_data.items : [];
  if (meta) {
    const ordered = items.length
      ? items.map((item) => meta[item.media_id])
      : Object.values(meta);
    for (const entry of ordered) pushImage(out, fromMediaMeta(entry));
  }

  if (!out.length && post.preview && Array.isArray(post.preview.images)) {
    for (const image of post.preview.images) {
      const source = image && image.source ? image.source.url : '';
      const name = /preview\.redd\.it/i.test(source) && !/external-preview/i.test(source)
        ? imageNameFromUrl(source)
        : '';
      if (name) pushImage(out, `https://i.redd.it/${name}`);
    }
  }

  if (!out.length) {
    const thumb = typeof post.thumbnail === 'string' ? unescapeUrl(post.thumbnail) : '';
    const images = post.preview && Array.isArray(post.preview.images) ? post.preview.images : [];
    const source = images[0] && images[0].source ? unescapeUrl(images[0].source.url) : '';
    if (/^https?:\/\//i.test(thumb) && !/external-preview\.redd\.it/i.test(thumb)) pushImage(out, thumb);
    else if (/^https?:\/\//i.test(source)) pushImage(out, source);
    else if (/^https?:\/\//i.test(thumb)) pushImage(out, thumb);
  }
  return out.slice(0, 4).map((item) => item.url);
}

async function fetchJson(url, attempts = 6) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    if (res.status === 429 || res.status === 503) {
      const reset = Number(res.headers.get('x-ratelimit-reset') || 0);
      const waitMs = (Math.min(Math.max(reset || 5, 2), 90) * 1000) + 800;
      console.error(`wait ${Math.round(waitMs / 1000)}s after HTTP ${res.status}`);
      await sleep(waitMs);
      lastError = new Error(`HTTP ${res.status}`);
      continue;
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`HTTP ${res.status} ${text.slice(0, 180)}`);
    }
    return res.json();
  }
  throw lastError || new Error('fetch failed');
}

async function fetchPosts(ids) {
  const byId = new Map();
  const chunkSize = 400;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const url = `${ARCHIVE}/posts/ids?ids=${encodeURIComponent(chunk.join(','))}`;
    let payload;
    try {
      payload = await fetchJson(url);
    } catch (err) {
      console.error('archive posts failed', err.message);
      continue;
    }
    const rows = Array.isArray(payload && payload.data) ? payload.data : [];
    for (const post of rows) {
      if (post && post.id) byId.set(String(post.id), post);
    }
    console.error(`archive posts ${byId.size}/${ids.length}`);
  }
  return byId;
}

async function fetchComments(ids) {
  const byId = new Map();
  if (!ids.length) return byId;
  const base = `${ARCHIVE}/comments/ids?ids=${encodeURIComponent(ids.join(','))}`;
  const urls = [
    `${base}&fields=${encodeURIComponent('id,author,body,link_id')}`,
    base,
  ];
  for (const url of urls) {
    try {
      const payload = await fetchJson(url);
      const rows = Array.isArray(payload && payload.data) ? payload.data : [];
      for (const row of rows) {
        if (row && row.id) byId.set(String(row.id), row);
      }
      return byId;
    } catch (err) {
      console.error('archive comments attempt failed', err.message);
    }
  }
  return byId;
}

async function fetchOEmbed(pageUrl) {
  const endpoint = `https://www.reddit.com/oembed?url=${encodeURIComponent(pageUrl)}`;
  const res = await fetch(endpoint, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (res.status === 429) {
    const reset = Number(res.headers.get('x-ratelimit-reset') || res.headers.get('retry-after') || 2);
    await sleep(Math.min(Math.max(reset, 1), 30) * 1000);
    return null;
  }
  if (!res.ok) return null;
  return res.json();
}

function all(db, sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function fingerprint(db, sql) {
  const hash = crypto.createHash('sha256');
  for (const row of all(db, sql)) hash.update(JSON.stringify(row));
  return hash.digest('hex');
}

const SQL = await initSqlJs({
  locateFile: (file) => path.join(root, 'vendor/sql.js', file),
});
const db = new SQL.Database(fs.readFileSync(dbPath));
const untouchedSql = `
  SELECT id, u, c, d, t, s, a, an, tx, m, tg
  FROM items
  WHERE lower(u) NOT LIKE '%reddit.com%' AND lower(u) NOT LIKE '%redd.it%'
  ORDER BY id
`;
const beforeUntouched = fingerprint(db, untouchedSql);
const beforeCount = all(db, 'SELECT COUNT(*) AS n FROM items')[0].n;

const redditRows = all(
  db,
  "SELECT id, u, s, a, tx, m FROM items WHERE lower(u) LIKE '%reddit.com%' OR lower(u) LIKE '%redd.it%' ORDER BY id"
);
const groups = new Map();
for (const row of redditRows) {
  const parsed = parseReddit(row.u);
  if (!parsed) continue;
  if (!groups.has(parsed.postId)) groups.set(parsed.postId, []);
  groups.get(parsed.postId).push({ row, parsed });
}

const posts = await fetchPosts([...groups.keys()]);
const commentIds = [...new Set(
  redditRows.map((row) => parseReddit(row.u)).filter((parsed) => parsed && parsed.commentId).map((parsed) => parsed.commentId)
)];
const comments = await fetchComments(commentIds);

let oembedUsed = 0;
let oembedFail = 0;
const missingIds = [...groups.keys()].filter((id) => !posts.has(id));
for (const id of missingIds) {
  const sample = groups.get(id)[0].row.u;
  let payload = null;
  try {
    payload = await fetchOEmbed(sample);
  } catch (err) {
    console.error('oembed failed', id, err.message);
  }
  if (!payload) {
    oembedFail += 1;
    await sleep(350);
    continue;
  }
  oembedUsed += 1;
  posts.set(id, {
    id,
    title: payload.title || '',
    author: payload.author_name || '',
    selftext: '',
    url: sample,
    oembed: true,
  });
  await sleep(350);
}

const update = db.prepare('UPDATE items SET s = ?, a = ?, tx = ?, m = ? WHERE id = ?');
const stats = {
  redditRows: redditRows.length,
  redditPosts: groups.size,
  unparsed: redditRows.filter((row) => !parseReddit(row.u)).length,
  archivePosts: [...posts.values()].filter((post) => !post.oembed).length,
  oembedPosts: oembedUsed,
  oembedFail,
  commentBodies: 0,
  rich: 0,
  partial: 0,
  fallback: 0,
  withImage: 0,
  withBody: 0,
  withAuthor: 0,
};
db.run('BEGIN');
for (const row of redditRows) {
  const parsed = parseReddit(row.u);
  const post = parsed ? posts.get(parsed.postId) : null;
  if (!post) {
    stats.fallback += 1;
    continue;
  }
  const comment = parsed.commentId ? comments.get(parsed.commentId) : null;
  const selftext = cleanBody(post.selftext);
  const commentBody = comment ? cleanBody(comment.body) : '';
  let text = selftext;
  let author = cleanAuthor(post.author);
  if (!text && commentBody) {
    text = commentBody;
    const commentAuthor = cleanAuthor(comment.author);
    if (commentAuthor) author = commentAuthor;
    stats.commentBodies += 1;
  }
  const title = cleanTitle(post.title);
  const images = post.oembed ? [] : postImages(post);
  const nextS = title || row.s || '';
  const nextA = author || row.a || '';
  const nextTx = text || row.tx || null;
  const nextM = images.length ? JSON.stringify(images) : (row.m || null);
  const changed = nextS !== (row.s || '')
    || nextA !== (row.a || '')
    || (nextTx || null) !== (row.tx || null)
    || (nextM || null) !== (row.m || null);
  if (changed) update.run([nextS, nextA, nextTx, nextM, row.id]);
  const hasBody = Boolean(nextTx);
  const hasImage = Boolean(nextM && nextM !== '[]');
  const hasAuthor = Boolean(nextA);
  if (hasImage) stats.withImage += 1;
  if (hasBody) stats.withBody += 1;
  if (hasAuthor) stats.withAuthor += 1;
  if (!changed) stats.fallback += 1;
  else if (hasBody || hasImage) stats.rich += 1;
  else stats.partial += 1;
}
db.run('COMMIT');
update.free();

const afterUntouched = fingerprint(db, untouchedSql);
if (afterUntouched !== beforeUntouched) {
  throw new Error('non-reddit rows changed');
}
const afterCount = all(db, 'SELECT COUNT(*) AS n FROM items')[0].n;
if (afterCount !== beforeCount) throw new Error(`count ${afterCount} != ${beforeCount}`);

db.run('VACUUM');
const colInfo = db.prepare('PRAGMA table_info(items)');
const colNames = [];
while (colInfo.step()) colNames.push(colInfo.getAsObject().name);
colInfo.free();
const tgCol = colNames.includes('tg_url') ? 'tg_url' : 'NULL AS tg_url';
const dump = db.prepare(`SELECT id, u, c, d, t, s, a, an, tx, m, tg, ${tgCol} FROM items ORDER BY id`);
const dumped = [];
while (dump.step()) dumped.push(itemFromSqlRow(dump.getAsObject()));
dump.free();
writeItems(jsonlPath, dumped);
const bytes = db.export();
db.close();
const check = new SQL.Database(bytes);
const reopened = check.exec('SELECT COUNT(*) FROM items')[0].values[0][0];
const richCheck = check.exec(`
  SELECT
    SUM(CASE WHEN tx IS NOT NULL AND tx != '' THEN 1 ELSE 0 END),
    SUM(CASE WHEN m IS NOT NULL AND m != '' AND m != '[]' THEN 1 ELSE 0 END),
    SUM(CASE WHEN a IS NOT NULL AND a != '' THEN 1 ELSE 0 END)
  FROM items
  WHERE lower(u) LIKE '%reddit.com%' OR lower(u) LIKE '%redd.it%'
`)[0].values[0];
check.close();
if (reopened !== beforeCount) throw new Error('reopen mismatch');

if (!stats.rich && !stats.partial) {
  throw new Error('no reddit rows gained metadata; database not written');
}
fs.writeFileSync(dbPath, Buffer.from(bytes));
const report = {
  ...stats,
  dbBytes: fs.statSync(dbPath).size,
  reopenedBody: richCheck[0],
  reopenedImage: richCheck[1],
  reopenedAuthor: richCheck[2],
};
console.log(JSON.stringify(report, null, 2));
