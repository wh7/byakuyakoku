/**
 * Fill items.tg_url from exported notes or a data.js that has message_ids.
 *
 * Channel -1002255873470 → https://t.me/c/2255873470/<message_id>
 * When several ids are present, the last one in a data.js array is kept.
 * Markdown lines use the largest msg# seen for that URL.
 *
 *   node scripts/apply_tg_urls.mjs export.md [more.md|data.js ...]
 *
 * Rows with no message id are left null. This does not invent ids.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemFromSqlRow, jsonlPath, writeItems } from './jsonl.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const initSqlJs = require(path.join(root, 'vendor/sql.js/sql-wasm.js'));
const TG_CHANNEL = '2255873470';

function normUrl(raw) {
  try {
    const url = new URL(String(raw).trim());
    let host = url.hostname.toLowerCase();
    if (host === 'twitter.com' || host === 'mobile.twitter.com' || host === 'mobile.x.com') host = 'x.com';
    if (host.startsWith('www.')) host = host.slice(4);
    return `${host}${url.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return '';
  }
}

function linkFor(messageId) {
  return `https://t.me/c/${TG_CHANNEL}/${messageId}`;
}

function absorbText(map, text) {
  if (text.includes('window.BOOKMARKS=') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
    let json = text.trim();
    if (json.startsWith('window.BOOKMARKS=')) json = json.slice('window.BOOKMARKS='.length);
    if (json.endsWith(';')) json = json.slice(0, -1);
    try {
      const data = JSON.parse(json);
      const items = Array.isArray(data) ? data : data.items;
      if (Array.isArray(items)) {
        for (const it of items) {
          const key = normUrl(it.u || it.url || '');
          const raw = Array.isArray(it.message_ids) ? it.message_ids : (it.message_id != null ? [it.message_id] : []);
          const ids = raw.map(Number).filter((n) => Number.isInteger(n) && n > 0);
          if (!key || !ids.length) continue;
          map.set(key, ids[ids.length - 1]);
        }
        return;
      }
    } catch {
      // fall through to line scan
    }
  }
  for (const line of text.split('\n')) {
    const msg = line.match(/msg#(\d+)/);
    const urls = line.match(/https?:\/\/[^\s)]+/g);
    if (!msg || !urls) continue;
    const key = normUrl(urls[urls.length - 1]);
    const id = Number(msg[1]);
    if (!key || !id) continue;
    const prev = map.get(key);
    if (!prev || id > prev) map.set(key, id);
  }
}

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: node scripts/apply_tg_urls.mjs <export.md|data.js> [...]');
  process.exit(1);
}

const map = new Map();
for (const file of files) absorbText(map, fs.readFileSync(file, 'utf8'));

const SQL = await initSqlJs({
  locateFile: (file) => path.join(root, 'vendor/sql.js', file),
});
const dbPath = path.join(root, 'bookmarks.db');
const db = new SQL.Database(fs.readFileSync(dbPath));
const cols = [];
const info = db.prepare('PRAGMA table_info(items)');
while (info.step()) cols.push(info.getAsObject().name);
info.free();
if (!cols.includes('tg_url')) db.run('ALTER TABLE items ADD COLUMN tg_url TEXT');

const read = db.prepare('SELECT id, u FROM items');
const rows = [];
while (read.step()) rows.push(read.getAsObject());
read.free();

const update = db.prepare('UPDATE items SET tg_url = ? WHERE id = ?');
db.run('BEGIN');
let matched = 0;
for (const row of rows) {
  const id = map.get(normUrl(row.u));
  if (!id) continue;
  update.run([linkFor(id), row.id]);
  matched += 1;
}
db.run('COMMIT');
update.free();
db.run('VACUUM');
const dump = db.prepare('SELECT id, u, c, d, t, s, a, an, tx, m, tg, tg_url FROM items ORDER BY id');
const dumped = [];
while (dump.step()) dumped.push(itemFromSqlRow(dump.getAsObject()));
dump.free();
writeItems(jsonlPath, dumped);
const bytes = db.export();
db.close();
fs.writeFileSync(dbPath, Buffer.from(bytes));
console.log(JSON.stringify({
  sources: map.size,
  rows: rows.length,
  withTgUrl: matched,
  withoutTgUrl: rows.length - matched,
}, null, 2));
