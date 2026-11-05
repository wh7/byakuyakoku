/**
 * Dump bookmarks.db to data/bookmarks.jsonl.
 *   node scripts/export_jsonl.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { itemFromSqlRow, jsonlPath, rootDir, writeItems } from './jsonl.mjs';

const require = createRequire(import.meta.url);
const initSqlJs = require(path.join(rootDir, 'vendor/sql.js/sql-wasm.js'));
const SQL = await initSqlJs({
  locateFile: (file) => path.join(rootDir, 'vendor/sql.js', file),
});
const db = new SQL.Database(fs.readFileSync(path.join(rootDir, 'bookmarks.db')));
const stmt = db.prepare('SELECT id, u, c, d, t, s, a, an, tx, m, tg, tg_url FROM items ORDER BY id');
const items = [];
while (stmt.step()) items.push(itemFromSqlRow(stmt.getAsObject()));
stmt.free();
db.close();
writeItems(jsonlPath, items);
const bytes = fs.statSync(jsonlPath).size;
console.log(JSON.stringify({ items: items.length, jsonlBytes: bytes, path: jsonlPath }));
