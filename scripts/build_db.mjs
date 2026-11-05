/**
 * Build bookmarks.db from data/bookmarks.jsonl (or a legacy data.js).
 *
 *   node scripts/build_db.mjs
 *   node scripts/build_db.mjs data/bookmarks.jsonl
 *   node scripts/build_db.mjs /path/to/data.js
 *
 * Reddit text and images are not in a raw data.js. After a data.js import,
 * run scripts/enrich_reddit.mjs, then scripts/mirror_media.mjs.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonl, rootDir } from './jsonl.mjs';

const require = createRequire(import.meta.url);
const { build, normalize } = require(path.join(rootDir, 'vendor/db_build.js'));
const initSqlJs = require(path.join(rootDir, 'vendor/sql.js/sql-wasm.js'));

const TG_CHANNEL = '2255873470';

function telegramUrl(it) {
  if (typeof it.tg_url === 'string' && /^https:\/\/t\.me\/c\/\d+\/\d+$/.test(it.tg_url)) return it.tg_url;
  const raw = Array.isArray(it.message_ids) ? it.message_ids : (it.message_id != null ? [it.message_id] : []);
  const ids = raw.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return null;
  return `https://t.me/c/${TG_CHANNEL}/${ids[ids.length - 1]}`;
}

function loadInput(src) {
  const text = fs.readFileSync(src, 'utf8').trim();
  if (src.endsWith('.jsonl') || text.startsWith('{') && text.includes('\n')) {
    return readJsonl(src).items.map((item) => normalize({ ...item, tg_url: item.tg_url || telegramUrl(item) }));
  }
  let json = text;
  if (json.startsWith('window.BOOKMARKS=')) json = json.slice('window.BOOKMARKS='.length);
  if (json.endsWith(';')) json = json.slice(0, -1);
  const data = JSON.parse(json);
  const items = data.items;
  if (!Array.isArray(items) || !items.length) throw new Error('data.js has no items');
  return items.map((it, i) => normalize({
    ...it,
    id: it.id ?? i + 1,
    tg_url: it.tg_url || telegramUrl(it),
  }));
}

const src = process.argv[2] || path.join(rootDir, 'data', 'bookmarks.jsonl');
if (!fs.existsSync(src)) {
  console.error('usage: node scripts/build_db.mjs [data/bookmarks.jsonl|data.js]');
  process.exit(1);
}
const items = loadInput(src);

const SQL = await initSqlJs({
  locateFile: (file) => path.join(rootDir, 'vendor/sql.js', file),
});
const bytes = build(SQL, items);
const out = path.join(rootDir, 'bookmarks.db');
fs.writeFileSync(out, Buffer.from(bytes));

function all(db, sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

const db = new SQL.Database(fs.readFileSync(out));
const roundtrip = all(db, 'SELECT id, u, c, d, t, s, a, an, tx, m, tg, tg_url FROM items ORDER BY id');
if (roundtrip.length !== items.length) throw new Error(`row count ${roundtrip.length} != ${items.length}`);
const byId = new Map(items.map((it) => [it.id, it]));
for (const row of roundtrip) {
  const it = byId.get(row.id);
  const media = it.media.length ? it.media : null;
  const same = row.u === it.url
    && row.c === it.category
    && row.d === it.domain
    && row.t === it.saved_at
    && row.s === it.title
    && row.a === it.account
    && (row.an ?? null) === it.account_name
    && (row.tx ?? null) === it.text
    && JSON.stringify(row.m ? JSON.parse(row.m) : null) === JSON.stringify(media)
    && JSON.stringify(JSON.parse(row.tg)) === JSON.stringify(it.tags)
    && (row.tg_url ?? null) === it.tg_url;
  if (!same) throw new Error(`roundtrip mismatch at id ${row.id} url ${it.url}`);
}

function likePattern(q) {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

function sqlMatchIds(q) {
  const p = likePattern(q);
  const acc = q.startsWith('@') ? q.slice(1) : q;
  const pAcc = likePattern(acc);
  return new Set(all(
    db,
    `SELECT id FROM items WHERE
      ifnull(u,'') LIKE ? ESCAPE '\\'
      OR ifnull(d,'') LIKE ? ESCAPE '\\'
      OR ifnull(s,'') LIKE ? ESCAPE '\\'
      OR ifnull(an,'') LIKE ? ESCAPE '\\'
      OR ifnull(tx,'') LIKE ? ESCAPE '\\'
      OR ifnull(tg,'') LIKE ? ESCAPE '\\'
      OR ifnull(a,'') LIKE ? ESCAPE '\\'
      OR ('@' || ifnull(a,'')) LIKE ? ESCAPE '\\'`,
    [p, p, p, p, p, p, pAcc, p]
  ).map((r) => r.id));
}

function jsMatchIds(q) {
  const ql = q.toLowerCase();
  const qAcc = ql.startsWith('@') ? ql.slice(1) : ql;
  const ids = new Set();
  for (const it of items) {
    const tg = (it.tags || []).join(' ');
    const hit = [it.url, it.domain, it.title, it.account_name, it.text, tg].some((v) => (v || '').toLowerCase().includes(ql))
      || ((it.account || '').toLowerCase().includes(qAcc))
      || (`@${it.account || ''}`).toLowerCase().includes(ql);
    if (hit) ids.add(it.id);
  }
  return ids;
}

const queries = ['karpathy', '机器学习', 'AI', '@theo', 'github.com', '中国', 'a', 'transformer', 'Rust', '论文'];
for (const q of queries) {
  const a = sqlMatchIds(q);
  const b = jsMatchIds(q);
  if (a.size !== b.size || [...a].some((id) => !b.has(id))) {
    const onlySql = [...a].filter((id) => !b.has(id)).slice(0, 5);
    const onlyJs = [...b].filter((id) => !a.has(id)).slice(0, 5);
    throw new Error(`search mismatch for ${JSON.stringify(q)} sql=${a.size} js=${b.size} onlySql=${onlySql} onlyJs=${onlyJs}`);
  }
}

const t0 = Date.now();
for (let n = 0; n < 20; n++) sqlMatchIds(queries[n % queries.length]);
const searchMs = Date.now() - t0;
const cats = all(db, 'SELECT c, COUNT(*) AS n FROM items GROUP BY c');
db.close();

let mediaRefs = 0;
let localRefs = 0;
for (const it of items) {
  for (const entry of it.media) {
    mediaRefs += 1;
    const src = typeof entry === 'string' ? entry : entry && entry.src;
    if (typeof src === 'string' && src.startsWith('media/')) localRefs += 1;
  }
}

console.log(JSON.stringify({
  items: items.length,
  dbBytes: fs.statSync(out).size,
  searchMs20: searchMs,
  cats: Object.fromEntries(cats.map((r) => [r.c, r.n])),
  mediaRefs,
  localMediaRefs: localRefs,
  hotlinkMediaRefs: mediaRefs - localRefs,
}, null, 2));
