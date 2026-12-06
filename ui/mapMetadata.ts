import type { TestMapMetadata } from './mapParameters';

// The server caches failed downloads/calculations for one minute.
export const MAP_METADATA_RETRY_MS = 65000;
// When a live local tosu read temporarily falls back to osu.ppy.sh, retry local
// recovery quickly (remote stays cached 24h on the server so retries are cheap).
export const LOCAL_METADATA_RETRY_MS = 5000;
const MD5 = /^[0-9a-f]{32}$/;
const cache = new Map<string, Promise<TestMapMetadata | null>>();
const queue: Array<() => void> = [];
let active = 0;

type LocalMetadataListener = (beatmapId: number, mod: string, metadata: TestMapMetadata) => void;
const localListeners = new Set<LocalMetadataListener>();

export function onLocalMetadataUpdate(listener: LocalMetadataListener) {
  localListeners.add(listener);
  return () => { localListeners.delete(listener); };
}

function schedule<T>(task: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const run = () => {
      active += 1;
      task().then(resolve, reject).finally(() => {
        active -= 1;
        queue.shift()?.();
      });
    };
    if (active < 2) run();
    else queue.push(run);
  });
}

// Keep one request per beatmap/mod/verified-source for the overlay, and avoid
// saturating browser connections while remote pool preloads are rate-limited.
// Live-selected maps bypass the preload queue and only persist in the live
// cache when the server actually served the matching local tosu MD5 file;
// remote fallbacks and unversioned live reads are never cached permanently.
export function mapFileMetadata(beatmapId: number, mod = '', sourceKey = 'remote'): Promise<TestMapMetadata | null> {
  if (!Number.isSafeInteger(beatmapId) || beatmapId <= 0) return Promise.resolve(null);
  const isLive = sourceKey.startsWith('live:');
  const liveMd5 = isLive ? sourceKey.slice(5).trim().toLowerCase() : '';
  const versionedLive = isLive && MD5.test(liveMd5);
  const key = isLive
    ? `${beatmapId}:${mod}:live:${versionedLive ? liveMd5 : 'unversioned'}`
    : `${beatmapId}:${mod}:remote`;
  const existing = cache.get(key);
  if (existing) return existing;
  const runFetch = () => fetch(`/api/beatmaps/${beatmapId}/metadata${mod ? `/${mod}` : ''}`, { cache: 'no-store' })
    .then(async response => {
      if (!response.ok) return null;
      const value = await response.json() as TestMapMetadata;
      return value?.beatmapId === beatmapId && value.source === 'osu-file' ? value : null;
    })
    .catch(() => null);
  const request = (isLive ? runFetch() : schedule(runFetch)).then(value => {
    const keepLive = versionedLive && value?.fileOrigin === 'tosu-local' &&
      (!value.fileMd5 || value.fileMd5.toLowerCase() === liveMd5);
    const keep = value && (!isLive || keepLive);
    if (!keep && cache.get(key) === request) cache.delete(key);
    if (value?.fileOrigin === 'tosu-local') {
      for (const listener of localListeners) listener(beatmapId, mod, value);
    }
    return value;
  });
  cache.set(key, request);
  return request;
}
