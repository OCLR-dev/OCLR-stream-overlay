import { currentPoolEntry } from '../src/playing-layout.js';
import { testModForCategory } from './beatmap-calculation.js';
import { createBeatmapMetadataResolver } from './beatmap-metadata.js';
import { StableIndex, stableFile, stableFolders } from './stable-files.js';

const keyOf = entry => `${entry.beatmapId}:${testModForCategory(entry.mod)}`;
const complete = value => value?.calculation?.stars != null;

export class PoolPreparation {
  constructor({ index = new StableIndex(), resolve = createBeatmapMetadataResolver() } = {}) {
    this.index = index;
    this.resolve = resolve;
    this.results = new Map();
    this.candidate = [];
    this.pool = [];
  }

  attach(store) {
    this.store = store;
    this.unsubscribe = store.subscribe(() => {
      const { state, live } = store;
      const frame = live.tosu.status === 'live' ? live.tosu.data : null;
      const current = currentPoolEntry(state, frame?.beatmap.id);
      const checksum = frame?.beatmap.checksum?.toLowerCase();
      const expected = current?.beatmapId === frame?.beatmap.id && /^[a-f0-9]{32}$/.test(checksum) ? checksum : null;
      // A missing frame must not release the previous map, even if BP is absent.
      const inGame = [3, 4].includes(frame?.tourney?.ipcState);
      let locked = this.locked;
      if (frame && !inGame) locked = null;
      else if (inGame && current) locked = keyOf(current);
      const priority = locked ?? (current && keyOf(current));
      if (this.pool === state.pool && priority === this.priority && expected === this.expected && locked === this.locked) return;
      this.pool = state.pool;
      this.priority = priority;
      this.expected = expected;
      this.locked = locked;
      this.schedule();
    });
    this.timer = setInterval(() => { if (!this.running) this.schedule(); }, 15000);
    this.timer.unref();
  }

  setFolders = (url, raw) => {
    const folders = stableFolders(url, raw);
    if (!folders || (folders.game === this.folders?.game && folders.songs === this.folders.songs)) return;
    this.folders = folders;
    this.schedule();
  };

  select(entries) {
    if (this.candidate.map(keyOf).join() === entries.map(keyOf).join()) return;
    this.candidate = entries;
    this.schedule();
  }

  get(id, mod) {
    return this.results.get(`${id}:${mod}`) ?? null;
  }

  publish() {
    const files = {};
    const count = entries => entries.filter(entry => complete(this.results.get(keyOf(entry)))).length;
    for (const entry of this.pool) {
      const key = keyOf(entry);
      const result = this.results.get(key);
      if (result) files[key] = result.fileMd5 + (complete(result) ? '' : '-partial');
    }
    const status = { files, ready: count(this.pool), candidate: count(this.candidate), total: this.candidate.length };
    if (JSON.stringify(status) === JSON.stringify(this.store.live.beatmaps)) return;
    this.store.live.beatmaps = status;
    this.store.emit();
  }

  // Rebuild from current demand after each change. An in-flight calculation
  // finishes and populates the content cache, but abandoned jobs never start.
  schedule() {
    if (this.closed || !this.store) return;
    this.dirty = true;
    if (this.running) return;
    this.running = true;
    this.idle = Promise.resolve().then(async () => {
      while (this.dirty && !this.closed) {
        this.dirty = false;
        try { await this.prepare(); }
        catch (error) {
          if (!this.closed) console.warn('Stable index unavailable', error.code || error.message);
        }
      }
      this.running = false;
    });
  }

  async prepare() {
    const current = this.pool.find(entry => keyOf(entry) === this.priority);
    const entries = [...(current ? [current] : []), ...this.pool, ...this.candidate];
    const jobs = new Map(entries.map(entry => [keyOf(entry), entry]));
    for (const key of this.results.keys()) if (!jobs.has(key)) this.results.delete(key);
    this.publish();
    if (!jobs.size || !this.folders || this.closed) return;
    const rows = await this.index.lookup(this.folders, [...new Set(entries.map(entry => entry.beatmapId))]);
    for (const [key, entry] of jobs) {
      if (this.dirty || this.closed) return;
      const previous = this.results.get(key);
      if (key === this.locked && complete(previous)) continue;
      const id = entry.beatmapId;
      const file = stableFile(this.folders.songs, rows.get(id), id === current?.beatmapId ? this.expected : null);
      if (!file) {
        this.results.delete(key);
        continue;
      }
      if (previous?.fileMd5 === file.checksum && complete(previous)) continue;
      const result = await this.resolve(id, testModForCategory(entry.mod), file);
      if (this.dirty || this.closed) return;
      if (result) this.results.set(key, result);
      else this.results.delete(key);
      this.publish();
    }
    if (!this.closed) this.publish();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.unsubscribe?.();
    this.index.close();
  }
}
