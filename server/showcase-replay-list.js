import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { boundedBody } from './beatmap-metadata.js';
import { replayLimit } from './showcase-website.js';
import { cachedReplay, localReplayMetadata, prepareStableReplay, saveCachedReplay, stageReplayFile } from './showcase-replay-files.js';
import { checkInstallation, checkReplay, localOrder, mapLimit, playlist, readLocalMap, removeReplay,
  replayPath, saveReplay, verifyReplay } from './showcase-local.js';

const activePhases = ['loading', 'waiting', 'playing'];
const poolChanged = 'Showcase 图池已更新，请核对当前列表后重试。';
const websiteChanged = '网站回放清单已变化，请刷新后重试。';
const invalidatesReplays = error => [401, 403, 404, 409].includes(error.status);

export class ShowcaseReplayList {
  constructor(store, streaming, prepareReplay = prepareStableReplay, folders = () => null) {
    this.store = store;
    this.streaming = streaming;
    this.prepareReplay = prepareReplay;
    this.folders = folders;
    this.issues = new Map();
    this.local = new Map();
    this.remote = new Map();
    this.selected = new Map();
    this.cached = new Map();
    this.downloads = new Map();
    this.cacheFailures = new Map();
    this.cacheController = new AbortController();
    this.listeners = new Set();
    this.generation = 0;
    this.playback = { phase: 'idle', slotId: null, message: '' };
  }

  emit() { for (const listener of this.listeners) listener(); }

  sync() {
    const token = this.store.currentPoolToken();
    const source = this.store.state.website;
    const auth = this.streaming.showcaseConnection();
    if (this.token !== token) {
      const base = JSON.stringify([this.store.state.pool, source]);
      if (this.base !== base) {
        this.base = base;
        for (const replay of this.local.values()) void replay.file.dispose?.();
        this.local.clear();
        this.selected.clear();
        this.clearRemote();
        this.refreshing = null;
        this.status = source ? 'unread' : 'local';
        this.message = '';
      }
      this.token = token;
      const pool = playlist(this.store.state);
      for (const [id, replay] of this.local) {
        if (pool.some(map => map.id === id)) continue;
        this.local.delete(id);
        this.selected.delete(id);
        void replay.file.dispose?.();
      }
      for (const id of this.issues.keys()) if (!this.local.has(id)) this.issues.delete(id);
      this.cursor = this.next = null;
      this.playback = { phase: 'idle', slotId: null, message: '' };
      this.store.obs()?.cancelShowcaseAttempt?.(poolChanged);
    }
    for (const { slotId, beatmapId, ...option } of this.store.state.replays || []) {
      if (this.local.get(slotId)?.option.id === option.id) continue;
      this.local.set(slotId, { option, file: { path: replayPath(this.store.file, option.id) } });
      this.selected.set(slotId, option.id);
    }
    if (this.connection !== auth.connection) {
      this.connection = auth.connection;
      if (source) {
        this.clearRemote();
        this.refreshing = null;
        if (this.status !== 'stale') {
          this.status = 'unread';
          this.message = '';
        }
      }
    }
    return source;
  }

  clearRemote() {
    this.cacheController.abort(new Error(websiteChanged));
    this.cacheController = new AbortController();
    for (const file of this.cached.values()) void file.dispose?.();
    this.cached.clear();
    this.downloads.clear();
    this.cacheFailures.clear();
    this.cacheJob = null;
    this.remote.clear();
    for (const [slotId, id] of this.selected) if (id !== this.local.get(slotId)?.option.id) this.selected.delete(slotId);
  }

  replayOptions(slotId) {
    const local = this.local.get(slotId);
    return [...(this.remote.get(slotId) || []), ...(local ? [local.option] : [])];
  }

  selectedId(slotId, options = this.replayOptions(slotId)) {
    const selected = this.selected.get(slotId);
    return options.some(option => option.id === selected) ? selected : options.length === 1 ? options[0].id : null;
  }

  nextSlot() {
    const pool = playlist(this.store.state);
    if (this.next) return this.next;
    if (this.playback.phase === 'failed') return this.playback.slotId;
    return pool[pool.findIndex(slot => slot.id === this.cursor) + 1]?.id ?? null;
  }

  snapshot() {
    const source = this.sync();
    const rows = playlist(this.store.state).map(slot => {
      const options = this.replayOptions(slot.id);
      const selectedId = this.selectedId(slot.id, options);
      const cached = this.cached.has(selectedId);
      const cacheError = this.cacheFailures.get(selectedId);
      return { slotId: slot.id, localIssue: this.issues.get(slot.id), options, selectedId,
        ...(cached ? { cached } : cacheError ? { cacheError } : {}) };
    });
    const selectedWebsite = rows.filter(row => this.remote.get(row.slotId)?.some(option => option.id === row.selectedId));
    const snapshot = {
      poolToken: this.token, generation: this.generation, nextSlot: this.nextSlot(),
      playback: this.playback, status: this.refreshing ? 'refreshing' : this.status, message: this.message,
      gate: this.store.obs()?.replayLaunchGate?.() || 'off',
      rows,
      ...(source ? { cache: { running: !!this.cacheJob, total: selectedWebsite.length,
        ready: selectedWebsite.filter(row => row.cached).length,
        failed: selectedWebsite.filter(row => row.cacheError).length } } : {}),
    };
    const rendered = JSON.stringify(snapshot);
    if (rendered !== this.lastSnapshot) {
      this.revision = (this.revision || 0) + 1;
      this.lastSnapshot = rendered;
    }
    return { ...snapshot, revision: this.revision };
  }

  websiteError(error) {
    this.message = error.message;
    if (error.status === 404 || error.status === 409) {
      this.clearRemote();
      this.status = 'stale';
      this.message = '网站图池已变化。请管理员授权新版图池和回放，再从 OCLR 网站重新选择图池。';
    } else {
      if (error.status === 401 || error.status === 403) this.clearRemote();
      this.status = 'error';
    }
  }

  websiteInput(source) {
    return { edition: source.edition, poolId: source.pool.id, version: source.pool.version, connection: this.connection };
  }

  cachePath(source, slotId, id) {
    if (!this.store.file) return null;
    const key = createHash('sha256').update(JSON.stringify([source.edition, source.pool.id, source.pool.version, slotId, id])).digest('hex');
    return join(dirname(this.store.file), 'showcase-replay-cache', key + '.osr');
  }

  async refresh(source) {
    if (!source || this.status === 'stale') return;
    const task = Symbol();
    this.refreshing = task;
    this.message = '';
    this.emit();
    const input = this.websiteInput(source);
    try {
      const lookup = source.entriesById || (await this.streaming.readShowcase(input)).data.source.entriesById;
      const { data, isCurrent } = await this.streaming.readShowcase({ ...input, replays: true });
      this.sync();
      if (this.refreshing !== task || !isCurrent()) return;
      const byEntry = new Map(lookup?.map(row => [row.slot, row.entryId]));
      const remote = new Map();
      if (data.size !== byEntry.size) throw new Error('网站回放与当前图池不匹配，请重新导入图池。');
      for (const slot of this.store.state.pool) {
        const row = data.get(byEntry.get(slot.label));
        if (!row || row.slot !== slot.label) throw new Error('网站回放与当前图池不匹配，请重新导入图池。');
        remote.set(slot.id, row.replays);
      }
      const ids = new Set([...remote.values()].flatMap(options => options.map(option => option.id)));
      if (this.store.file) {
        const candidates = [...remote].flatMap(([slotId, options]) =>
          options.map(({ id }) => [id, this.cachePath(source, slotId, id), this.cached.get(id)]));
        const restored = await Promise.all(candidates.map(async ([id, path, previous]) => [id, await cachedReplay(path, replayLimit), previous]));
        this.sync();
        if (this.closed || this.refreshing !== task || !isCurrent()) return;
        for (const [id, file, previous] of restored) {
          if (this.cached.get(id) !== previous || previous?.dispose) continue;
          if (file) this.cached.set(id, file);
          else this.cached.delete(id);
        }
      }
      this.remote = remote;
      for (const [id, file] of this.cached) {
        if (!ids.has(id)) {
          this.cached.delete(id);
          void file.dispose?.();
        }
      }
      for (const [slotId, id] of this.selected) {
        if (!this.replayOptions(slotId).some(replay => replay.id === id)) this.selected.delete(slotId);
      }
      this.status = 'ready';
    } catch (error) {
      this.sync();
      if (this.refreshing === task) this.websiteError(error);
    } finally {
      if (this.refreshing === task) this.refreshing = null;
      this.emit();
    }
  }

  downloadReplay(source, slotId, id) {
    const pending = this.downloads.get(id);
    if (pending) return pending;
    const { signal } = this.cacheController;
    const download = (async () => {
      const { data, isCurrent } = await this.streaming.readShowcase({ ...this.websiteInput(source), replayId: id, signal });
      const current = () => {
        this.sync();
        return !signal.aborted && isCurrent() && this.selectedId(slotId) === id;
      };
      if (!current()) throw new Error(websiteChanged);
      const path = this.cachePath(source, slotId, id);
      const file = path ? await saveCachedReplay(path, data, current) : await stageReplayFile(data);
      if (!file || !current()) {
        void file?.dispose?.();
        throw new Error(websiteChanged);
      }
      this.cached.set(id, file);
      this.cacheFailures.delete(id);
      return { file, isCurrent: () => !signal.aborted && isCurrent() };
    })().finally(() => {
      if (this.downloads.get(id) === download) this.downloads.delete(id);
    });
    this.downloads.set(id, download);
    return download;
  }

  async cacheSelected(source) {
    if (this.cacheJob || !source || this.status !== 'ready') return;
    const next = this.nextSlot();
    const queue = this.store.state.pool.flatMap(({ id: slotId }) => {
      const id = this.selectedId(slotId);
      return this.remote.get(slotId)?.some(option => option.id === id) && !this.cached.has(id) ? [{ slotId, id }] : [];
    });
    const start = queue.findIndex(row => row.slotId === next);
    if (start > 0) queue.push(...queue.splice(0, start));
    if (!queue.length) return;
    const job = Symbol();
    this.cacheJob = job;
    this.emit();
    try {
      for (const { slotId, id } of queue) {
        if (this.cacheJob !== job) break;
        if (this.selectedId(slotId) !== id || this.cached.has(id)) continue;
        this.cacheFailures.delete(id);
        this.emit();
        try { await this.downloadReplay(source, slotId, id); }
        catch (error) {
          this.sync();
          if (this.cacheJob !== job) break;
          if (invalidatesReplays(error)) { this.websiteError(error); break; }
          if (this.selectedId(slotId) === id) this.cacheFailures.set(id, error.message);
          if (error.status === 429) break;
        }
        this.emit();
      }
    } finally {
      if (this.cacheJob === job) this.cacheJob = null;
      this.emit();
    }
  }

  async attach(input, bytes, map, adding = false) {
    const option = { id: randomUUID(), local: true, ...localReplayMetadata(input.filename, bytes) };
    verifyReplay(map, option);
    const file = this.store.file ? await saveReplay(this.store.file, option.id, bytes) : await stageReplayFile(bytes);
    try {
      if (adding || this.store.file) {
        await this.store.command({ poolToken: input.poolToken }, null, state => {
          if (this.closed) throw new Error(poolChanged);
          const next = { ...state };
          if (adding) {
            const pool = [...playlist(state)];
            if (!Number.isInteger(input.position) || input.position < 0 || input.position > pool.length) throw new Error('请选择播放位置。');
            pool.splice(input.position, 0, map);
            next.localMaps = localOrder(pool);
          }
          if (this.store.file) {
            next.replays = (state.replays || []).filter(item => item.slotId !== map.id);
            next.replays.push({ ...option, slotId: map.id, beatmapId: map.beatmapId });
          }
          return next;
        });
      }
      this.sync();
      if (!this.store.file) {
        if (this.closed || (!adding && input.poolToken !== this.token)) throw new Error(poolChanged);
        const previous = this.local.get(map.id);
        this.local.set(map.id, { option, file });
        this.selected.set(map.id, option.id);
        if (previous) void previous.file.dispose();
      }
    } catch (error) {
      if (this.store.file) await removeReplay(this.store.file, option.id);
      else await file.dispose();
      throw error;
    }
    if (map.checksum) {
      const checked = await checkInstallation([map], this.folders());
      if (this.local.get(map.id)?.option.id === option.id) this.issues.set(map.id, checked.get(map.id));
    } else this.issues.set(map.id, '');
  }

  async checkLocal() {
    const token = this.token;
    const maps = playlist(this.store.state).filter(map => map.checksum);
    const issues = maps.length ? await checkInstallation(maps, this.folders()) : new Map();
    for (const [slotId, replay] of this.local) {
      try {
        await checkReplay(replay);
        if (!issues.has(slotId)) issues.set(slotId, '');
      } catch (error) { issues.set(slotId, error.message); }
    }
    if (this.token === token) this.issues = issues;
  }

  async play(input, source) {
    const slotId = input.action === 'repeat' ? this.playback.slotId : this.nextSlot();
    if (!slotId) throw new Error('已到清单末尾，请点选一行或重播本张。');
    const slot = playlist(this.store.state).find(entry => entry.id === slotId);
    const id = this.selectedId(slotId);
    if (!id) {
      const reason = this.replayOptions(slotId).length ? '请选择一份回放' : '尚未上传，请补文件或点选其他已就绪的行';
      throw new Error(`${slot.label} ${reason}。`);
    }
    if (input.slotId !== slotId || input.replayId !== id || input.generation !== this.generation) {
      throw new Error('回放选择已变化，请核对清单后重试。');
    }
    const obs = this.store.obs();
    if (obs?.replayLaunchGate?.() !== 'ready') throw new Error('请将 OBS 切到 Showcase 并等遮挡确认后重试。');
    const programRevision = obs.programRevision;
    const playback = { phase: 'loading', slotId, message: '' };
    this.playback = playback;
    obs.holdShowcaseReplay();
    this.generation++;
    this.emit();
    let isCurrent = () => true;
    const local = this.local.get(slotId);
    const validate = () => {
      this.sync();
      if (this.closed || this.playback !== playback) throw new Error(poolChanged);
      if (!isCurrent()) throw new Error('OCLR 授权已切换，请刷新回放后重试。');
    };
    const notify = (phase, message = '') => {
      if (this.playback !== playback) return;
      Object.assign(playback, { phase, message });
      if (phase === 'completed') {
        this.cursor = slotId;
        this.next = null;
      }
      this.emit();
    };
    try {
      let file = local?.file;
      if (local?.option.id !== id) {
        const cached = this.cached.get(id);
        try {
          const usable = cached?.dispose ? cached : await cachedReplay(cached?.path, replayLimit);
          if (usable) {
            const { signal } = this.cacheController;
            const read = await this.streaming.readShowcase({ ...this.websiteInput(source), replays: true, signal });
            if (![...read.data.values()].some(row => row.slot === slot.label && row.replays.some(replay => replay.id === id))) {
              throw Object.assign(new Error(websiteChanged), { status: 409 });
            }
            isCurrent = () => !signal.aborted && read.isCurrent();
            file = usable;
          } else {
            this.cached.delete(id);
            ({ file, isCurrent } = await this.downloadReplay(source, slotId, id));
          }
        } catch (error) {
          this.sync();
          if (this.playback === playback && source === this.store.state.website && invalidatesReplays(error)) {
            this.websiteError(error);
          }
          throw error;
        }
        validate();
      }
      if (local?.option.id === id) await checkReplay(local);
      const launch = await this.prepareReplay(file.path);
      await obs.launchShowcaseReplay({ map: slot.checksum || String(slot.beatmapId), slotId, programRevision, launch, validate, notify });
    } catch (error) {
      if (this.playback === playback && playback.phase === 'loading') notify('failed', this.status === 'stale' ? this.message : error.message);
    }
  }

  async command(input, bytes, mapBytes) {
    const source = this.sync();
    if (this.closed || input?.poolToken !== this.token) throw new Error(poolChanged);
    if (this.refreshing && input.action === 'refresh') return this.snapshot();
    if (this.refreshing || activePhases.includes(this.playback.phase)) throw new Error('正在处理回放，请等当前操作结束。');
    if (this.editing) throw new Error('正在保存本地清单，请稍候。');
    if (['add-map', 'remove-map', 'attach', 'check-local'].includes(input.action)) {
      this.editing = true;
      try {
        if (input.action === 'add-map' && mapBytes) {
          await this.attach(input, bytes, readLocalMap(input.label, mapBytes), true);
        } else if (input.action === 'check-local') await this.checkLocal();
        else {
          const map = playlist(this.store.state).find(entry => entry.id === input.slotId);
          if (!map) throw new Error('请从当前图池选择 Slot。');
          if (input.action === 'attach') await this.attach(input, bytes, map);
          else if (input.action === 'remove-map' && map.checksum) {
            await this.store.command({ poolToken: input.poolToken }, null, state => ({
              ...state, localMaps: localOrder(playlist(state).filter(item => item.id !== map.id)),
              replays: state.replays?.filter(item => item.slotId !== map.id),
            }));
            this.sync();
          } else throw new Error('请选择本地谱面。');
        }
      } finally { this.editing = false; }
    } else if (input.action === 'refresh') await this.refresh(source);
    else if (input.action === 'cache') void this.cacheSelected(source);
    else if (input.action === 'play' || input.action === 'repeat') await this.play(input, source);
    else {
      const slot = playlist(this.store.state).find(entry => entry.id === input.slotId);
      if (!slot) throw new Error('请从当前图池选择 Slot。');
      if (input.action === 'select') {
        if (!this.replayOptions(slot.id).some(option => option.id === input.replayId)) throw new Error('该回放已不可用，请刷新清单。');
        this.selected.set(slot.id, input.replayId);
      } else if (input.action === 'next') {
        if (!this.selectedId(slot.id)) throw new Error(`请先为 ${slot.label} 选择回放。`);
        this.next = slot.id;
      } else throw new Error('请刷新 Showcase 操作页后重试。');
    }
    this.emit();
    return this.snapshot();
  }

  close() {
    this.closed = true;
    this.clearRemote();
    for (const replay of this.local.values()) void replay.file.dispose?.();
  }
}

export async function replayHttp(req, res, url, list, stream, send) {
  const root = '/api/showcase/replays';
  const adding = url.pathname === root + '/map';
  const file = url.pathname === root + '/file';
  const events = url.pathname === root + '/events';
  if (!file && url.search) return send(400, { error: { code: 'INVALID_QUERY' } });
  if (req.method === 'GET' && !file && !adding) {
    if (!events) return send(200, list.snapshot());
    const subscribe = listener => {
      const receive = () => listener(list.snapshot());
      list.listeners.add(receive);
      const unsubscribeCover = list.store.obs()?.subscribeCover(receive);
      receive();
      return () => { unsubscribeCover?.(); list.listeners.delete(receive); };
    };
    stream(res, () => list.snapshot(), subscribe);
    return true;
  }
  if (req.method !== 'POST' || events) return send(405, { error: { code: 'METHOD_NOT_ALLOWED' } });
  const type = req.headers['content-type']?.split(';')[0].trim();
  if (req.headers.origin !== `http://${req.headers.host}` || type !== (adding ? 'multipart/form-data' : file ? 'application/octet-stream' : 'application/json')) {
    return send(403, { error: { code: 'SAME_ORIGIN_REQUIRED' } });
  }
  let body;
  try {
    body = await boundedBody({ headers: new Headers(req.headers), body: req.iterator({ destroyOnReturn: false }) }, adding ? mapLimit + replayLimit + 16384 : file ? replayLimit : 4096);
  } catch { return send(413, { error: { message: adding ? '谱面最大 2 MiB，回放最大 8 MiB。' : file ? '回放文件最大 8 MiB。' : '回放操作请求过长。' } }); }
  try {
    if (adding) {
      const form = await new Response(body, { headers: { 'Content-Type': req.headers['content-type'] } }).formData();
      const map = form.get('map');
      const replay = form.get('replay');
      if (!(map instanceof File) || !/\.osu$/i.test(map.name) || map.size > mapLimit ||
          !(replay instanceof File) || replay.size > replayLimit) throw new Error('请选择 .osu（最大 2 MiB）和 .osr（最大 8 MiB）。');
      const input = { action: 'add-map', poolToken: form.get('poolToken'), label: form.get('label'),
        position: Number(form.get('position') || NaN), filename: replay.name };
      return send(200, await list.command(input, Buffer.from(await replay.arrayBuffer()), Buffer.from(await map.arrayBuffer())));
    }
    const input = file ? { ...Object.fromEntries(url.searchParams), action: 'attach' } : JSON.parse(body.toString('utf8'));
    if (!file && ['attach', 'add-map'].includes(input?.action)) return send(400, { error: { message: '请选择 .osr 文件。' } });
    return send(200, await list.command(input, body));
  } catch (error) {
    return send(409, { error: { message: error.message }, snapshot: list.snapshot() });
  }
}
