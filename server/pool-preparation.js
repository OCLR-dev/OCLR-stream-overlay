import { currentPoolEntry } from '../src/playing-layout.js';
import { testModForCategory } from './beatmap-calculation.js';
import { boundedBody, createBeatmapMetadataResolver } from './beatmap-metadata.js';
import { StableIndex, resolveStableFile, stableFolders } from './stable-files.js';

const keyOf = entry => `${entry.beatmapId}:${testModForCategory(entry.mod)}`;
const complete = value => value?.calculation?.stars != null;
const positiveId = value => Number.isSafeInteger(value) && value > 0;

function localTosuFileUrl(wsUrl) {
  try {
    const url = new URL(wsUrl);
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search) return null;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
    url.protocol = url.protocol === 'ws:' ? 'http:' : 'https:';
    url.pathname = '/files/beatmap/file';
    url.hash = '';
    return url.href;
  } catch { return null; }
}

export class PoolPreparation {
  constructor({ index = new StableIndex(), resolve = createBeatmapMetadataResolver(), fetchImpl = fetch } = {}) {
    this.index = index;
    this.resolve = resolve;
    this.fetchImpl = fetchImpl;
    this.results = new Map();
    this.verifiedChecksums = new Map();
    this.verifiedSetIds = new Map();
    this.liveBeatmap = null;
    this.tosuFileUrl = null;
    this.candidate = [];
    this.pool = [];
  }

  attach(store) {
    this.store = store;
    this.unsubscribe = store.subscribe(() => {
      const { state, live } = store;
      const isLiveReal = live.sources?.tosu !== 'simulated' && live.tosu.status === 'live';
      const frame = live.tosu.status === 'live' ? live.tosu.data : null;
      const current = currentPoolEntry(state, frame?.beatmap.id);
      const checksum = frame?.beatmap.checksum?.toLowerCase();
      const validChecksum = /^[a-f0-9]{32}$/.test(checksum) ? checksum : null;
      const expected = current?.beatmapId === frame?.beatmap.id && validChecksum ? validChecksum : null;
      let liveChanged = false;
      const poolIds = new Set(state.pool.map(entry => entry.beatmapId));
      for (const id of this.verifiedChecksums.keys()) if (!poolIds.has(id)) this.verifiedChecksums.delete(id);
      for (const id of this.verifiedSetIds.keys()) if (!poolIds.has(id)) this.verifiedSetIds.delete(id);
      if (isLiveReal && positiveId(frame?.beatmap?.id)) {
        const liveId = frame.beatmap.id;
        if (poolIds.has(liveId)) {
          if (validChecksum && this.verifiedChecksums.get(liveId) !== validChecksum) {
            this.verifiedChecksums.set(liveId, validChecksum);
            liveChanged = true;
          }
          if (positiveId(frame.beatmap.setId) && this.verifiedSetIds.get(liveId) !== frame.beatmap.setId) {
            this.verifiedSetIds.set(liveId, frame.beatmap.setId);
          }
        }
        const nextLive = { id: liveId, checksum: validChecksum };
        if (this.liveBeatmap?.id !== nextLive.id || this.liveBeatmap?.checksum !== nextLive.checksum) {
          this.liveBeatmap = nextLive;
          liveChanged = true;
        }
      } else if (this.liveBeatmap !== null) {
        this.liveBeatmap = null;
      }
      // A missing frame must not release the previous map, even if BP is absent.
      const inGame = [3, 4].includes(frame?.tourney?.ipcState);
      let locked = this.locked;
      if (frame && !inGame) locked = null;
      else if (inGame && current) locked = keyOf(current);
      const priority = locked ?? (current && keyOf(current));
      if (!liveChanged && this.pool === state.pool && priority === this.priority && expected === this.expected && locked === this.locked) return;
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
    const fileUrl = localTosuFileUrl(url);
    if (fileUrl) this.tosuFileUrl = fileUrl;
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

  setIdFor(id) {
    return this.verifiedSetIds.get(id) ?? null;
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

  liveTosuFile(id) {
    if (!this.tosuFileUrl || this.liveBeatmap?.id !== id || !this.liveBeatmap.checksum) return null;
    const url = this.tosuFileUrl;
    const checksum = this.liveBeatmap.checksum;
    return {
      checksum,
      read: async () => {
        const response = await this.fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(3000) });
        if (!response.ok) throw new Error('LOCAL_BEATMAP_UNAVAILABLE');
        return boundedBody(response, 2 * 1024 * 1024);
      },
    };
  }

  async prepare() {
    const current = this.pool.find(entry => keyOf(entry) === this.priority);
    const entries = [...(current ? [current] : []), ...this.pool, ...this.candidate];
    const jobs = new Map(entries.map(entry => [keyOf(entry), entry]));
    for (const key of this.results.keys()) if (!jobs.has(key)) this.results.delete(key);
    this.publish();
    if (!jobs.size || (!this.folders && !this.tosuFileUrl) || this.closed) return;
    let rows = new Map();
    if (this.folders) {
      try {
        rows = await this.index.lookup(this.folders, [...new Set(entries.map(entry => entry.beatmapId))]);
      } catch (error) {
        if (!this.tosuFileUrl) throw error;
      }
    }
    for (const [key, entry] of jobs) {
      if (this.dirty || this.closed) return;
      const previous = this.results.get(key);
      if (key === this.locked && complete(previous)) continue;
      const id = entry.beatmapId;
      const expected = (id === current?.beatmapId ? this.expected : null) || this.verifiedChecksums.get(id) || null;
      let file = this.folders ? await resolveStableFile(this.folders.songs, rows.get(id) ?? [], expected) : null;
      if (!file) {
        if (expected && previous?.fileMd5 === expected && complete(previous)) continue;
        file = this.liveTosuFile(id);
      }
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
