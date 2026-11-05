/**
 * Build bookmarks.db from a data.js (`window.BOOKMARKS=...`).
 * Uses the vendored sql.js so the file matches the browser engine.
 *
 *   node scripts/build_db.mjs /path/to/data.js
 *
 * Reddit 正文和图片不在 data.js 里。重建后运行 scripts/enrich_reddit.mjs。
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const initSqlJs = require(path.join(root, 'vendor/sql.js/sql-wasm.js'));

// Private channel -1002255873470. t.me/c/ links use the id without the -100 prefix.
const TG_CHANNEL = '2255873470';

function telegramUrl(it) {
  if (typeof it.tg_url === 'string' && /^https:\/\/t\.me\/c\/\d+\/\d+$/.test(it.tg_url)) return it.tg_url;
  const raw = Array.isArray(it.message_ids) ? it.message_ids : (it.message_id != null ? [it.message_id] : []);
  const ids = raw.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return null;
  return `https://t.me/c/${TG_CHANNEL}/${ids[ids.length - 1]}`;
}

const src = process.argv[2];
if (!src) {
  console.error('usage: node scripts/build_db.mjs /path/to/data.js');
  process.exit(1);
}

let text = fs.readFileSync(src, 'utf8').trim();
if (text.startsWith('window.BOOKMARKS=')) text = text.slice('window.BOOKMARKS='.length);
if (text.endsWith(';')) text = text.slice(0, -1);
const data = JSON.parse(text);
const items = data.items;
if (!Array.isArray(items) || !items.length) {
  throw new Error('data.js has no items');
}

const SQL = await initSqlJs({
  locateFile: (file) => path.join(root, 'vendor/sql.js', file),
});
const db = new SQL.Database();
db.run('PRAGMA journal_mode = OFF');
db.run('PRAGMA synchronous = OFF');
db.run(`
  CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    u TEXT NOT NULL,
    c TEXT NOT NULL,
    d TEXT,
    t TEXT NOT NULL,
    s TEXT,
    a TEXT,
    an TEXT,
    tx TEXT,
    m TEXT,
    tg TEXT,
    tg_url TEXT
  );
  CREATE TABLE item_tags (
    item_id INTEGER NOT NULL,
    tag TEXT NOT NULL
  );
`);

const insertItem = db.prepare(
  'INSERT INTO items (id, u, c, d, t, s, a, an, tx, m, tg, tg_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
);
const insertTag = db.prepare('INSERT INTO item_tags (item_id, tag) VALUES (?, ?)');

db.run('BEGIN');
items.forEach((it, i) => {
  const id = i + 1;
  const tags = Array.isArray(it.tg) ? it.tg : [];
  const media = Array.isArray(it.m) && it.m.length ? JSON.stringify(it.m) : null;
  insertItem.run([
    id,
    it.u,
    it.c,
    it.d ?? '',
    it.t ?? '',
    it.s ?? '',
    it.a ?? '',
    it.an || null,
    it.tx || null,
    media,
    JSON.stringify(tags),
    telegramUrl(it),
  ]);
  for (const tag of tags) insertTag.run([id, String(tag)]);
});
db.run('COMMIT');
insertItem.free();
insertTag.free();

db.run('CREATE INDEX idx_items_c_t ON items(c, t, id)');
db.run('CREATE INDEX idx_items_t ON items(t, id)');
db.run('CREATE INDEX idx_items_a ON items(a)');
db.run('CREATE INDEX idx_tags_tag ON item_tags(tag, item_id)');
db.run('CREATE INDEX idx_tags_item ON item_tags(item_id)');
db.run('ANALYZE');
db.run('VACUUM');

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

const roundtrip = all('SELECT id, u, c, d, t, s, a, an, tx, m, tg, tg_url FROM items ORDER BY id');
if (roundtrip.length !== items.length) {
  throw new Error(`row count ${roundtrip.length} != ${items.length}`);
}
for (let i = 0; i < items.length; i++) {
  const it = items[i];
  const row = roundtrip[i];
  const tags = Array.isArray(it.tg) ? it.tg : [];
  const media = Array.isArray(it.m) && it.m.length ? it.m : null;
  const same = row.u === it.u
    && row.c === it.c
    && row.d === (it.d ?? '')
    && row.t === (it.t ?? '')
    && row.s === (it.s ?? '')
    && row.a === (it.a ?? '')
    && (row.an ?? null) === (it.an || null)
    && (row.tx ?? null) === (it.tx || null)
    && JSON.stringify(row.m ? JSON.parse(row.m) : null) === JSON.stringify(media)
    && JSON.stringify(JSON.parse(row.tg)) === JSON.stringify(tags)
    && (row.tg_url ?? null) === telegramUrl(it);
  if (!same) {
    throw new Error(`roundtrip mismatch at id ${row.id} url ${it.u}`);
  }
}

function likePattern(q) {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

function sqlMatchIds(q) {
  const p = likePattern(q);
  const acc = q.startsWith('@') ? q.slice(1) : q;
  const pAcc = likePattern(acc);
  return new Set(all(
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
  items.forEach((it, i) => {
    const tg = (it.tg || []).join(' ');
    const hit = [it.u, it.d, it.s, it.an, it.tx, tg].some((v) => (v || '').toLowerCase().includes(ql))
      || ((it.a || '').toLowerCase().includes(qAcc))
      || (`@${it.a || ''}`).toLowerCase().includes(ql);
    if (hit) ids.add(i + 1);
  });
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

const cats = all('SELECT c, COUNT(*) AS n FROM items GROUP BY c');
const mediaByCount = {};
for (const it of items) {
  const n = (it.m || []).length;
  mediaByCount[n] = (mediaByCount[n] || 0) + 1;
}

function sample(count) {
  const it = items.find((row) => (row.m || []).length === count && row.tx);
  if (!it) return null;
  return { u: it.u, s: (it.s || it.tx || '').slice(0, 48), n: (it.m || []).length };
}

const bytes = db.export();
db.close();
const db2 = new SQL.Database(bytes);
const reopened = db2.exec('SELECT COUNT(*) FROM items')[0].values[0][0];
db2.close();
if (reopened !== items.length) throw new Error(`reopen count ${reopened}`);

const out = path.join(root, 'bookmarks.db');
fs.writeFileSync(out, Buffer.from(bytes));

const fixtures = {
  count: items.length,
  cats: Object.fromEntries(cats.map((r) => [r.c, r.n])),
  media: {
    1: sample(1),
    2: sample(2),
    3: sample(3),
    4: sample(4),
  },
  article: items.find((it) => it.c === 'art'),
  dbBytes: fs.statSync(out).size,
  searchMs,
};
fs.writeFileSync('/tmp/byaku-fixtures.json', JSON.stringify(fixtures, null, 2));
console.log(JSON.stringify({
  items: items.length,
  dbBytes: fixtures.dbBytes,
  searchMs20: searchMs,
  cats: fixtures.cats,
  media: fixtures.media,
}, null, 2));
