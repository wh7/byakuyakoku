/**
 * Copy tweet and Reddit thumbnails into media/ and point JSONL at them.
 *
 *   node scripts/mirror_media.mjs
 *
 * Downloads pbs.twimg.com with name=small. Files already under about 64KB
 * are kept as-is. Larger files are scaled to 640px JPEG. Failures stay
 * hotlinked. Nothing is invented: non-images are skipped.
 * Safe to rerun. A media/ path whose file exists is left alone.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readJsonl, rootDir, writeItems } from './jsonl.mjs';

const MEDIA_DIR = path.join(rootDir, 'media');
const KEEP_UNDER = 64 * 1024;
const HARD_CAP = 180 * 1024;
const CONCURRENCY = 8;
const UA = 'byakuyakoku-mirror/1.0 (+https://wh7.github.io/byakuyakoku/)';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sniff(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.length >= 6) {
    const head = buf.toString('ascii', 0, 6);
    if (head === 'GIF87a' || head === 'GIF89a') return '.gif';
  }
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return '.webp';
  }
  return '';
}

function fetchUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.hostname === 'pbs.twimg.com' && url.pathname.startsWith('/media/')) {
      url.searchParams.set('name', 'small');
      return url.toString();
    }
    return raw;
  } catch {
    return raw;
  }
}

function remoteOf(entry) {
  if (typeof entry === 'string') return /^https?:\/\//i.test(entry) ? entry : '';
  if (!entry || typeof entry !== 'object') return '';
  if (typeof entry.remote === 'string' && /^https?:\/\//i.test(entry.remote)) return entry.remote;
  if (typeof entry.src === 'string' && /^https?:\/\//i.test(entry.src)) return entry.src;
  return '';
}

function localOf(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (typeof entry.src !== 'string' || !entry.src.startsWith('media/') || entry.src.includes('..')) return '';
  const abs = path.join(rootDir, entry.src);
  return fs.existsSync(abs) ? entry.src : '';
}

async function download(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
    headers: { 'User-Agent': UA, Accept: 'image/*,*/*;q=0.8' },
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > 12 * 1024 * 1024) throw new Error('too large');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 32) throw new Error('empty');
  if (buf.length > 12 * 1024 * 1024) throw new Error('too large');
  return buf;
}

function ffmpeg(input, output, edge, q) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', input,
      '-vf', `scale=${edge}:${edge}:force_original_aspect_ratio=decrease`,
      '-q:v', String(q),
      '-update', '1',
      output,
    ]);
    let err = '';
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(err.trim() || `ffmpeg ${code}`));
    });
  });
}

async function recompress(buf, edge, q) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'byaku-mir-'));
  try {
    const input = path.join(dir, `in${sniff(buf) || '.img'}`);
    const output = path.join(dir, 'out.jpg');
    await fs.promises.writeFile(input, buf);
    await ffmpeg(input, output, edge, q);
    const jpeg = await fs.promises.readFile(output);
    if (!jpeg.length || sniff(jpeg) !== '.jpg') throw new Error('bad jpeg');
    return jpeg;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

async function shrink(buf) {
  let best = null;
  for (const [edge, q] of [[640, 5], [480, 8], [320, 12]]) {
    try {
      const jpeg = await recompress(buf, edge, q);
      if (!best || jpeg.length < best.length) best = jpeg;
      if (jpeg.length <= HARD_CAP) return jpeg;
    } catch {
      // try a smaller pass
    }
  }
  return best && best.length <= HARD_CAP ? best : null;
}

async function storeImage(remote) {
  let last = 'failed';
  const requestUrl = fetchUrl(remote);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const buf = await download(requestUrl);
      const ext = sniff(buf);
      if (!ext) throw new Error('not an image');
      let out = buf;
      let outExt = ext;
      if (buf.length > KEEP_UNDER) {
        const jpeg = await shrink(buf);
        if (jpeg && jpeg.length && jpeg.length < buf.length) {
          out = jpeg;
          outExt = '.jpg';
        }
      }
      if (out.length > HARD_CAP) throw new Error('still large ' + out.length);
      const hash = crypto.createHash('sha256').update(out).digest('hex').slice(0, 20);
      const rel = `media/${hash}${outExt}`;
      const dest = path.join(rootDir, rel);
      if (!fs.existsSync(dest)) fs.writeFileSync(dest, out);
      return { rel, bytes: out.length };
    } catch (err) {
      last = err && err.message ? err.message : String(err);
      await sleep(400 * (attempt + 1));
    }
  }
  return { error: last };
}

async function pool(list, limit, worker) {
  let cursor = 0;
  async function run() {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      await worker(list[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, run));
}

fs.mkdirSync(MEDIA_DIR, { recursive: true });
const { items } = readJsonl();
const jobs = new Map();
let already = 0;
for (const item of items) {
  for (const entry of item.media) {
    if (localOf(entry)) {
      already += 1;
      continue;
    }
    const remote = remoteOf(entry);
    if (remote && !jobs.has(remote)) jobs.set(remote, null);
  }
}

const remotes = [...jobs.keys()];
let done = 0;
let ok = 0;
let failed = 0;
const failures = [];
await pool(remotes, CONCURRENCY, async (remote) => {
  const result = await storeImage(remote);
  jobs.set(remote, result);
  done += 1;
  if (result.rel) ok += 1;
  else {
    failed += 1;
    if (failures.length < 30) failures.push({ remote, error: result.error });
  }
  if (done % 100 === 0 || done === remotes.length) {
    console.log(`progress ${done}/${remotes.length} ok=${ok} failed=${failed}`);
  }
});

let mirroredRefs = 0;
let hotlinkRefs = 0;
const files = new Set();
for (const item of items) {
  item.media = item.media.map((entry) => {
    const local = localOf(entry);
    if (local) {
      mirroredRefs += 1;
      files.add(local);
      const remote = remoteOf(entry);
      return remote ? { src: local, remote } : { src: local, remote: null };
    }
    const remote = remoteOf(entry);
    const result = remote ? jobs.get(remote) : null;
    if (result && result.rel) {
      mirroredRefs += 1;
      files.add(result.rel);
      return { src: result.rel, remote };
    }
    if (remote) hotlinkRefs += 1;
    return entry;
  }).filter((entry) => {
    if (typeof entry === 'string') return entry.length > 0;
    return entry && (entry.src || entry.remote);
  });
}

writeItems(path.join(rootDir, 'data', 'bookmarks.jsonl'), items);

let mirrorBytes = 0;
for (const rel of files) {
  const abs = path.join(rootDir, rel);
  if (fs.existsSync(abs)) mirrorBytes += fs.statSync(abs).size;
}
const stats = {
  items: items.length,
  alreadyLocalRefs: already,
  uniqueFetched: remotes.length,
  mirroredFiles: files.size,
  mirroredRefs,
  hotlinkRefs,
  failed,
  mirrorBytes,
  sampleFailures: failures,
};
fs.writeFileSync('/tmp/mirror-stats.json', JSON.stringify(stats, null, 2));
console.log(JSON.stringify(stats, null, 2));
