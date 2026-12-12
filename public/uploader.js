// Resumable uploads for phones on patchy mobile data.
// Files go up in 8 MB chunks; after a network drop the upload resumes with the chunks the server
// doesn't have yet. If the page is closed, choosing the same file again continues where it stopped.
import { api } from './lib.js';

// Chunks go up three at a time: on mobile data and through tunnels that is much faster than one by one.
const PARALLEL = 3;
const STORE = 'nd-uploads';

const fileKey = (f) => `${f.name}|${f.size}|${f.lastModified}`;
function remembered() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}
function remember(key, id) {
  try {
    const all = remembered();
    if (id) all[key] = id; else delete all[key];
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch { /* private mode: resume-after-reload just won't work */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitOnline() {
  return navigator.onLine ? Promise.resolve() : new Promise((r) => window.addEventListener('online', r, { once: true }));
}

export class UploadQueue {
  constructor(onChange) {
    this.items = [];
    this.onChange = onChange;
    this.running = false;
    this.wakeLock = null;
  }

  get busy() { return this.items.some((i) => ['waiting', 'uploading', 'retrying'].includes(i.status)); }

  add(files, meta) {
    for (const file of files) {
      this.items.push({ file, ...meta, key: fileKey(file), status: 'waiting', sent: 0, error: '' });
    }
    this.onChange();
    this.run();
  }

  retry(item) {
    item.status = 'waiting';
    item.error = '';
    this.onChange();
    this.run();
  }

  async run() {
    if (this.running) return;
    this.running = true;
    await this.keepAwake(true);
    try {
      let item;
      while ((item = this.items.find((i) => i.status === 'waiting'))) await this.upload(item);
    } finally {
      this.running = false;
      await this.keepAwake(false);
    }
  }

  // Ask the phone not to sleep while uploading (supported on Android Chrome and iOS 16.4+).
  async keepAwake(on) {
    try {
      if (on && !this.wakeLock && 'wakeLock' in navigator) this.wakeLock = await navigator.wakeLock.request('screen');
      if (!on && this.wakeLock) { await this.wakeLock.release(); this.wakeLock = null; }
    } catch { /* not supported or denied */ }
  }

  async upload(item) {
    item.status = 'uploading';
    this.onChange();
    let failures = 0;
    for (;;) {
      try {
        const status = await this.session(item);
        await this.sendChunks(item, status);
        const done = await api(`/uploads/${status.id}/complete`, {
          method: 'POST', body: { note: item.note, location: item.location, folder: item.folder },
        });
        remember(item.key, null);
        item.assetId = done.id;
        item.status = 'done';
        this.onChange();
        return;
      } catch (e) {
        if (e.fatal) { item.status = 'error'; item.error = e.message; this.onChange(); return; }
        if (e.restart) { item.uploadId = null; continue; }
        // Network problem: wait and try again, forever, backing off up to 30 s.
        failures++;
        item.status = 'retrying';
        item.error = navigator.onLine ? 'Weak signal — retrying…' : 'No internet — will continue when back online…';
        this.onChange();
        await waitOnline();
        await sleep(Math.min(30000, 1000 * 2 ** Math.min(failures, 5)));
        item.status = 'uploading';
      }
    }
  }

  /** Send the chunks the server doesn't have yet, PARALLEL at a time. Throws on the first failure. */
  async sendChunks(item, status) {
    const { file } = item;
    const total = Math.ceil(file.size / status.chunkSize);
    const have = new Set(status.chunks);
    const pending = [];
    for (let i = 0; i < total; i++) if (!have.has(i)) pending.push(i);
    item.sent = status.received;
    this.onChange();
    let failed = null;
    const worker = async () => {
      while (pending.length && !failed) {
        const idx = pending.shift();
        const start = idx * status.chunkSize;
        const blob = file.slice(start, Math.min(start + status.chunkSize, file.size));
        try {
          const res = await fetch(`/api/uploads/${status.id}?chunk=${idx}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: blob,
          });
          const data = await res.json().catch(() => ({}));
          if (res.status === 404) { remember(item.key, null); throw Object.assign(new Error('Upload expired'), { restart: true }); }
          if (!res.ok) throw Object.assign(new Error(data.error || `Upload failed (${res.status})`), { fatal: res.status < 500 && res.status !== 408 && res.status !== 429 });
          item.sent += blob.size;
          item.status = 'uploading';
          this.onChange();
        } catch (e) {
          failed ??= e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, pending.length) }, worker));
    if (failed) throw failed;
  }

  /** The server's view of this upload: reuse one started earlier (even before a page reload), else create it. */
  async session(item) {
    const existing = item.uploadId || remembered()[item.key];
    if (existing) {
      try {
        const s = await api(`/uploads/${existing}`);
        item.uploadId = existing;
        return s;
      } catch (e) {
        if (!/not found/i.test(e.message)) throw e; // network trouble: retry later
        remember(item.key, null);
      }
    }
    try {
      const s = await api('/uploads', { method: 'POST', body: { name: item.file.name, size: item.file.size, mime: item.file.type || guessType(item.file.name) } });
      item.uploadId = s.id;
      remember(item.key, s.id);
      return s;
    } catch (e) {
      // A rejected file (wrong type, too big) is not worth retrying.
      if (navigator.onLine && !/fetch|network/i.test(e.message)) e.fatal = true;
      throw e;
    }
  }
}

function guessType(name) {
  const ext = name.split('.').pop().toLowerCase();
  return { mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', '3gp': 'video/3gpp', mkv: 'video/x-matroska', webm: 'video/webm',
    mts: 'video/mp2t', m2ts: 'video/mp2t', ts: 'video/mp2t', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg', mxf: 'video/mxf',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp' }[ext] || '';
}
