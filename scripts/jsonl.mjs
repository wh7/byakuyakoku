/**
 * Read and write data/bookmarks.jsonl. One JSON object per line.
 * Field names are the long form (url, category, saved_at, ...).
 * Ids stay stable; this module does not renumber.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { normalize, serialize } = require(path.join(root, 'vendor/db_build.js'));

export const rootDir = root;
export const jsonlPath = path.join(root, 'data', 'bookmarks.jsonl');

export function readJsonl(file = jsonlPath) {
  const text = fs.readFileSync(file, 'utf8');
  const items = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    items.push(normalize(JSON.parse(line)));
  }
  return { text, items };
}

export function writeItems(file, items) {
  const body = items.map((item) => serialize(item)).join('\n');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body ? `${body}\n` : '');
}

export function itemFromSqlRow(row) {
  return normalize({
    id: row.id,
    url: row.u,
    category: row.c,
    domain: row.d,
    saved_at: row.t,
    title: row.s,
    account: row.a,
    account_name: row.an,
    text: row.tx,
    media: row.m,
    tags: row.tg,
    tg_url: row.tg_url,
  });
}

export { normalize, serialize };
