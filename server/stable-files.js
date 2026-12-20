import { open, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Worker } from 'node:worker_threads';

const component = name => name && name !== '.' && name !== '..' && !/[\\/:\0]/.test(name);
const localPath = value => typeof value === 'string' && isAbsolute(value) && !/^[\\/]{2}/.test(value);

export function stableFolders(url, folders) {
  if (!URL.canParse(url) || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) return null;
  if (!localPath(folders?.game) || !localPath(folders.songs)) return null;
  return { game: folders.game, songs: folders.songs };
}

export function stableFile(songs, entries, expected) {
  const matches = expected ? entries.filter(row => row.checksum === expected) : entries;
  if (!matches.length || matches.some(row => row.checksum !== matches[0].checksum)) return null;
  const { folder, filename, checksum } = matches[0];
  if (!component(folder) || !component(filename) || !/\.osu$/i.test(filename)) return null;
  return { checksum, async read() {
    const root = await realpath(songs);
    const path = await realpath(join(root, folder, filename));
    const name = relative(root, path);
    if (isAbsolute(name) || name.startsWith('..' + sep) || !/\.osu$/i.test(path)) throw new Error('OUTSIDE_SONGS');
    const handle = await open(path, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error('INVALID_BEATMAP_SIZE');
      return await handle.readFile();
    } finally { await handle.close(); }
  } };
}

// When osu!.db holds stale duplicate entries for the same BID (e.g. an older
// deleted copy alongside the active file), drop missing files before judging ambiguity.
export async function resolveStableFile(songs, entries, expected) {
  const direct = stableFile(songs, entries, expected);
  if (direct || expected || !Array.isArray(entries) || entries.length <= 1) return direct;
  let root;
  try { root = await realpath(songs); } catch { return null; }
  const existing = [];
  for (const row of entries) {
    if (!row || !component(row.folder) || !component(row.filename) || !/\.osu$/i.test(row.filename)) continue;
    try {
      const path = await realpath(join(root, row.folder, row.filename));
      const name = relative(root, path);
      if (isAbsolute(name) || name.startsWith('..' + sep) || !/\.osu$/i.test(path)) continue;
      const info = await stat(path);
      if (info.isFile() && info.size <= 2 * 1024 * 1024) existing.push(row);
    } catch { /* Missing or unreadable duplicate entry. */ }
  }
  return existing.length ? stableFile(songs, existing, null) : null;
}

// One outstanding batch at a time, owned by the preparation loop.
export class StableIndex {
  async lookup({ game }, ids) {
    const path = resolve(game, 'osu!.db');
    const info = await stat(path);
    if (this.closed) return;
    const stamp = JSON.stringify([path, info.mtimeMs, info.size]);
    if (stamp === this.stamp && ids.every(id => this.rows.has(id))) return this.rows;
    const worker = this.worker ??= new Worker(new URL('./stable-database.js', import.meta.url));
    this.rows = await new Promise((resolve, reject) => {
      const finish = (error, result) => {
        worker.removeAllListeners('message');
        worker.removeAllListeners('exit');
        worker.removeAllListeners('error');
        if (error) {
          this.worker = null;
          reject(error);
        } else resolve(result);
      };
      worker.once('message', result => finish(null, result));
      worker.once('error', finish);
      worker.once('exit', () => finish(new Error('INDEX_EXITED')));
      worker.postMessage({ path, stamp, ids });
    });
    this.stamp = stamp;
    return this.rows;
  }

  close() {
    this.closed = true;
    void this.worker?.terminate();
  }
}
