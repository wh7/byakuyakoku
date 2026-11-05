/**
 * Shared bookmark model and SQLite builder.
 * Browser: global BookmarkDb. Node: module.exports.
 * JSONL is the source of truth; this only materializes bookmarks.db.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.BookmarkDb = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function asArray(value) {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string' && value) {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  function normalize(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('bad item');
    const id = Number(raw.id);
    const url = raw.url ?? raw.u;
    const category = raw.category ?? raw.c;
    if (!Number.isInteger(id) || id <= 0) throw new Error('bad id');
    if (typeof url !== 'string' || !url) throw new Error('bad url ' + id);
    if (typeof category !== 'string' || !category) throw new Error('bad category ' + id);
    const accountName = raw.account_name ?? raw.an ?? null;
    const text = raw.text ?? raw.tx ?? null;
    const tgUrl = raw.tg_url ?? null;
    return {
      id,
      url,
      category,
      domain: String(raw.domain ?? raw.d ?? ''),
      saved_at: String(raw.saved_at ?? raw.t ?? ''),
      title: String(raw.title ?? raw.s ?? ''),
      account: String(raw.account ?? raw.a ?? ''),
      account_name: accountName ? String(accountName) : null,
      text: text ? String(text) : null,
      media: asArray(raw.media ?? raw.m),
      tags: asArray(raw.tags ?? raw.tg).map((tag) => String(tag)),
      tg_url: tgUrl ? String(tgUrl) : null,
    };
  }

  function serialize(raw) {
    const item = normalize(raw);
    return JSON.stringify({
      id: item.id,
      url: item.url,
      category: item.category,
      domain: item.domain,
      saved_at: item.saved_at,
      title: item.title,
      account: item.account,
      account_name: item.account_name,
      text: item.text,
      media: item.media,
      tags: item.tags,
      tg_url: item.tg_url,
    });
  }

  function toRow(raw) {
    const item = normalize(raw);
    return {
      id: item.id,
      u: item.url,
      c: item.category,
      d: item.domain,
      t: item.saved_at,
      s: item.title,
      a: item.account,
      an: item.account_name,
      tx: item.text,
      m: item.media.length ? item.media : null,
      tg: item.tags,
      tg_url: item.tg_url,
    };
  }

  /**
   * Drop ids and/or splice raw JSONL lines back in.
   * Untouched lines stay byte-for-byte the same. Ids are not renumbered.
   */
  function editJsonl(text, opts) {
    const drop = new Set((opts && opts.dropIds) || []);
    const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
    const removed = [];
    const kept = [];
    for (const line of lines) {
      let id = 0;
      try {
        id = JSON.parse(line).id;
      } catch {
        kept.push({ id: 0, line });
        continue;
      }
      if (drop.has(id)) removed.push(line);
      else kept.push({ id, line });
    }
    const have = new Set(kept.map((row) => row.id));
    const restored = [];
    for (const line of (opts && opts.restoreLines) || []) {
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (!Number.isInteger(obj.id) || obj.id <= 0 || have.has(obj.id)) continue;
      have.add(obj.id);
      kept.push({ id: obj.id, line });
      restored.push(line);
    }
    kept.sort((a, b) => a.id - b.id);
    const next = kept.map((row) => row.line).join('\n');
    return {
      text: next ? `${next}\n` : '',
      removed,
      restored,
    };
  }

  function build(SQL, items) {
    if (!Array.isArray(items) || !items.length) throw new Error('no items');
    const rows = items.map(toRow);
    const seen = new Set();
    for (const row of rows) {
      if (seen.has(row.id)) throw new Error('duplicate id ' + row.id);
      seen.add(row.id);
    }
    const db = new SQL.Database();
    db.run('PRAGMA journal_mode = OFF');
    db.run('PRAGMA synchronous = OFF');
    db.run(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        u TEXT NOT NULL,
        c TEXT NOT NULL,
        d TEXT,
        t TEXT,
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
    for (const row of rows) {
      const media = row.m && row.m.length ? JSON.stringify(row.m) : null;
      insertItem.run([
        row.id,
        row.u,
        row.c,
        row.d,
        row.t,
        row.s,
        row.a,
        row.an,
        row.tx,
        media,
        JSON.stringify(row.tg || []),
        row.tg_url,
      ]);
      for (const tag of row.tg || []) insertTag.run([row.id, String(tag)]);
    }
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
    const count = db.exec('SELECT COUNT(*) FROM items')[0].values[0][0];
    if (count !== rows.length) {
      db.close();
      throw new Error('row count ' + count + ' != ' + rows.length);
    }
    const bytes = db.export();
    db.close();
    return bytes;
  }

  return { normalize, serialize, toRow, editJsonl, build };
});
