import { boundedBody, createBeatmapMetadataResolver } from './beatmap-metadata.js';
import { testModForCategory } from './beatmap-calculation.js';

const positiveId = value => Number.isSafeInteger(value) && value > 0;
const HOUR = 60 * 60 * 1000;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

function remember(cache, key, value, limit = 240) {
  if (cache.size >= limit) cache.delete(cache.keys().next().value);
  cache.set(key, value);
}

function matchingLive(snapshot, id) {
  const { live, tosu } = snapshot;
  const data = tosu.data;
  return live.sources?.tosu !== 'simulated' && tosu.status === 'live' && (typeof id === 'string'
    ? !(data?.beatmap.id > 0) && data?.beatmap.checksum?.toLowerCase() === id
    : data?.beatmap.id === id) ? data.beatmap : null;
}

export function createArtworkHandler(config, fetchImpl, store, showcase = null, beatmaps = null) {
  const resolveLocal = createBeatmapMetadataResolver();
  const metadataFor = async (id, entry, liveMap, mod = null) => {
    const prepared = beatmaps?.get(id, mod || testModForCategory(entry?.mod));
    if (mod || prepared) return prepared;
    // Title/set ID for a live Showcase map with no prepared pool entry.
    const checksum = liveMap?.checksum?.toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(checksum)) return null;
    const url = tosuFileUrl(config.wsUrl, '/files/beatmap/file');
    if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) return null;
    return resolveLocal(id, null, { checksum, async read() {
      const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw new Error('LOCAL_BEATMAP_UNAVAILABLE');
      return boundedBody(response, 2 * 1024 * 1024);
    } });
  };
  // Thumbnails need this match and telemetry, not a copy of the potentially
  // large historical catalogue for every image request.
  const snapshot = () => {
    // Portable startup binds the server before it restores the session.
    const current = config.session || store;
    return current ? { session: { pool: [...current.state.pool, ...(showcase?.state.website ? [] : showcase?.state.pool || [])] },
      live: current.live, tosu: config.getTosuSource?.() || current.live.tosu } : null;
  };
  const backgrounds = new Map(); const pending = new Map();
  return async (req, res, url) => {
    if (!url.pathname.startsWith('/api/beatmaps/')) return false;
    const match = url.pathname.match(/^\/api\/beatmaps\/([1-9]\d*|local-[a-f0-9]{32})\/(cover|list|fullsize|background|local-background|metadata)(?:\/(NM|HD|HR|DT|EZ|HT|FL))?$/);
    const checksum = match?.[1].startsWith('local-') ? match[1].slice(6) : null;
    const id = checksum || Number(match?.[1]);
    const current = snapshot();
    const entry = current?.session.pool.find(item => item.beatmapId === id);
    const fail = status => { res.writeHead(status, { 'Cache-Control': 'no-store' }); res.end(); return true; };
    if (req.method !== 'GET') return fail(405);
    if (!match || url.search || (!checksum && !positiveId(id))) return fail(404);
    if (checksum && (match[2] !== 'local-background' || showcase?.snapshot().currentMap?.checksum !== checksum)) return fail(404);
    if (!current) return fail(404);
    const liveMap = matchingLive(current, id);
    const localOnly = match[2] === 'local-background';
    const liveBackground = localOnly || match[2] === 'background';
    // The selected live map can be displayed before it belongs to a pool.
    // Keep metadata/calculation and arbitrary map requests restricted to the pool.
    if (localOnly ? !liveMap : !entry && !(liveBackground && liveMap)) return fail(404);
    if (match[3] && (match[2] !== 'metadata' || !current.session.pool.some(item => item.beatmapId === id && testModForCategory(item.mod) === match[3]))) return fail(404);
    if (match[2] === 'metadata') {
      const metadata = await metadataFor(id, entry, liveMap, match[3]);
      if (!metadata || !snapshot().session.pool.some(item => item.beatmapId === id)) return fail(404);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(metadata)); return true;
    }
    const wsUrl = config.wsUrl;
    const tosuUrl = liveBackground && liveMap ? tosuFileUrl(wsUrl, '/files/beatmap/background') : null;
    if (checksum && tosuUrl && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(tosuUrl).hostname)) return fail(404);
    if (tosuUrl) {
      const backgroundKey = map => JSON.stringify([tosuUrl, id, map.checksum, map.setId]);
      const key = backgroundKey(liveMap);
      let cached = backgrounds.get(key);
      if (!cached || cached.until <= Date.now()) {
        if (!pending.has(key)) pending.set(key, (async () => {
          let image = null;
          try {
            const response = await fetchImpl(tosuUrl, { headers: { Accept: 'image/*' }, redirect: 'error', signal: AbortSignal.timeout(5000) });
            const type = response.headers.get('content-type')?.split(';')[0];
            if (!response.ok || !IMAGE_TYPES.has(type)) throw new Error('INVALID_BACKGROUND');
            image = { type, bytes: await boundedBody(response, 8 * 1024 * 1024) };
            const latest = matchingLive(snapshot(), id);
            if (config.wsUrl !== wsUrl || !latest || backgroundKey(latest) !== key) image = null;
          } catch { /* Missing local artwork falls back to the verified official set. */ }
          const result = { image, until: Date.now() + (image ? HOUR : 10000) };
          remember(backgrounds, key, result, 8);
          return result;
        })());
        try { cached = await pending.get(key); } finally { pending.delete(key); }
      }
      const latest = matchingLive(snapshot(), id);
      // The shortcut follows tosu's selected map. A map/room change while the
      // response is in flight must never attach its background to the old card.
      if (cached.image && config.wsUrl === wsUrl && latest && backgroundKey(latest) === key) {
        res.writeHead(200, { 'Content-Type': cached.image.type, 'Content-Length': cached.image.bytes.length,
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Artwork-Source': 'tosu' });
        res.end(cached.image.bytes); return true;
      }
    }
    if (localOnly) return fail(404);
    const setId = positiveId(entry?.setId)
      ? entry.setId
      : positiveId(liveMap?.setId)
        ? liveMap.setId
        : positiveId(beatmaps?.setIdFor?.(id))
          ? beatmaps.setIdFor(id)
          : (await metadataFor(id, entry, liveMap))?.setId;
    const latest = snapshot();
    if (!setId || !(latest.session.pool.some(item => item.beatmapId === id) || match[2] === 'background' && matchingLive(latest, id))) return fail(404);
    const cover = match[2] === 'list' || match[2] === 'fullsize' ? match[2] : 'cover';
    res.writeHead(302, { Location: `https://assets.ppy.sh/beatmaps/${setId}/covers/${cover}.jpg`,
      'Cache-Control': 'public, max-age=3600', 'X-Artwork-Source': 'osu-cover' });
    res.end(); return true;
  };
}

function tosuFileUrl(wsUrl, pathname) {
  try {
    const url = new URL(wsUrl);
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search) return null;
    url.protocol = url.protocol === 'ws:' ? 'http:' : 'https:';
    url.pathname = pathname; url.hash = '';
    return url.href;
  } catch { return null; }
}
