import { createHash } from 'node:crypto';
import { calculateBeatmap, TEST_MODS } from './beatmap-calculation.js';

const positiveId = value => Number.isSafeInteger(value) && value > 0;

export async function boundedBody(response, limit, onBytes) {
  if (Number(response.headers.get('content-length')) > limit) throw new Error('BEATMAP_TOO_LARGE');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    onBytes?.(size);
    if (size > limit) throw new Error('BEATMAP_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function parseBeatmapMetadata(body, id, { officialDownload = false } = {}) {
  if (!positiveId(id) || !/^\uFEFF?osu file format v\d+/i.test(body)) return null;
  const sections = Object.create(null); let section = '';
  for (const line of body.split(/\r?\n/)) {
    const heading = line.trim().match(/^\[([^\]]+)\]$/);
    if (heading) { section = heading[1]; sections[section] = []; }
    else if (section && line.trim() && !line.trim().startsWith('//')) sections[section].push(line.trim());
  }
  const values = name => Object.fromEntries((sections[name] || []).flatMap(line => {
    const colon = line.indexOf(':');
    return colon < 0 ? [] : [[line.slice(0, colon).trim(), line.slice(colon + 1).trim()]];
  }));
  const metadata = values('Metadata');
  // Older official files can omit embedded IDs. Only the direct official
  // download URL may supply that identity; conflicting embedded IDs reject.
  if (metadata.BeatmapID === undefined ? !officialDownload : Number(metadata.BeatmapID) !== id) return null;
  const difficulty = values('Difficulty');
  const number = value => value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const timing = (sections.TimingPoints || []).flatMap(line => {
    const fields = line.split(',').map(field => field.trim());
    const time = Number(fields[0]); const beatLength = Number(fields[1]);
    if (!Number.isFinite(time) || !Number.isFinite(beatLength) || beatLength === 0) return [];
    return [{ time, beatLength, uninherited: fields[6] === undefined ? beatLength > 0 : fields[6] === '1' }];
  }).sort((a, b) => a.time - b.time);
  const bpms = timing.filter(point => point.uninherited && point.beatLength > 0).map(point => 60000 / point.beatLength);
  const sliderMultiplier = number(difficulty.SliderMultiplier) || 1.4;
  const objects = (sections.HitObjects || []).flatMap(line => {
    const fields = line.split(',');
    const time = Number(fields[2]); const type = Number(fields[3]);
    return Number.isFinite(time) && Number.isFinite(type) ? [{ time, type, fields }] : [];
  }).sort((a, b) => a.time - b.time);
  let timingIndex = 0; let redBeatLength = null; let inheritedBeatLength = null;
  let firstObject = null; let lastObject = null;
  for (const object of objects) {
    while (timingIndex < timing.length && timing[timingIndex].time <= object.time) {
      const point = timing[timingIndex++];
      if (point.uninherited) redBeatLength = point.beatLength;
      else inheritedBeatLength = point.beatLength;
    }
    let end = object.time;
    if (object.type & 2) {
      const spans = Math.max(1, Math.trunc(Number(object.fields[6]) || 1));
      const pixelLength = Number(object.fields[7]);
      const sv = inheritedBeatLength !== null && inheritedBeatLength < 0 ? -100 / inheritedBeatLength : 1;
      if (redBeatLength !== null && redBeatLength > 0 && pixelLength > 0 && sliderMultiplier > 0 && sv > 0) {
        end += redBeatLength * (pixelLength / (sliderMultiplier * 100 * sv)) * spans;
      }
    } else if (object.type & 8 || object.type & 128) {
      const endTime = Number(String(object.fields[5] ?? '').split(':')[0]);
      if (Number.isFinite(endTime)) end = Math.max(object.time, endTime);
    }
    firstObject = firstObject === null ? object.time : Math.min(firstObject, object.time);
    lastObject = lastObject === null ? end : Math.max(lastObject, end);
  }
  const setId = Number(metadata.BeatmapSetID);
  return { beatmapId: id, setId: positiveId(setId) ? setId : null, source: 'osu-file',
    title: metadata.Title || '', titleUnicode: metadata.TitleUnicode || '',
    artist: metadata.Artist || '', artistUnicode: metadata.ArtistUnicode || '',
    difficulty: metadata.Version || '',
    mapper: metadata.Creator || '',
    length: firstObject === null || lastObject === null ? null : Math.round((lastObject - firstObject) / 1000),
    objects: objects.length,
    stats: { cs: number(difficulty.CircleSize), hp: number(difficulty.HPDrainRate),
      ar: number(difficulty.ApproachRate), od: number(difficulty.OverallDifficulty),
      bpm: { min: bpms.length ? bpms.reduce((a, b) => Math.min(a, b)) : null, max: bpms.length ? bpms.reduce((a, b) => Math.max(a, b)) : null } } };
}

// Images and parameters share verified public-file metadata, request limits and
// cache. No OAuth key or current room is needed for original map attributes.
export function createBeatmapMetadataResolver(fetchImpl = fetch, { gapMs = 1000, now = Date.now } = {}) {
  const remoteCache = new Map(); const remotePending = new Map(); const remoteFiles = new Map();
  const localCache = new Map(); const localPending = new Map(); const localFiles = new Map();
  const calculations = new Map(); const calculating = new Map();
  let queue = Promise.resolve(); let lastRequest = 0;

  const expectedMd5 = value => typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value) ? value.toLowerCase() : null;
  const rememberBounded = (map, limit, key, value) => {
    if (map.size >= limit && !map.has(key)) map.delete(map.keys().next().value);
    map.set(key, value);
  };
  const calculationFor = (id, entry, mod) => {
    if (!entry?.metadata) return null;
    if (mod === null) return entry.metadata;
    const key = `${id}:${entry.checksum}:${mod}`;
    const hit = calculations.get(key);
    if (hit?.until > now()) return hit.value ? { ...entry.metadata, calculation: hit.value } : null;
    return undefined;
  };
  const withCalculation = async (id, entry, mod) => {
    const ready = calculationFor(id, entry, mod);
    if (ready !== undefined) return ready;
    if (!entry?.body) return null;
    const key = `${id}:${entry.checksum}:${mod}`;
    if (!calculating.has(key)) {
      calculating.set(key, calculateBeatmap(entry.body, mod).then(value => {
        const bpm = entry.metadata.stats.bpm;
        const calculation = { ...value, bpm: {
          min: bpm.min === null ? null : bpm.min * value.clockRate,
          max: bpm.max === null ? null : bpm.max * value.clockRate,
        } };
        rememberBounded(calculations, 240, key, { value: calculation, until: now() + 86400000 });
        return calculation;
      }));
    }
    try { return { ...entry.metadata, calculation: await calculating.get(key) }; }
    catch {
      rememberBounded(calculations, 240, key, { value: null, until: now() + 60000 });
      return null;
    }
    finally { calculating.delete(key); }
  };

  const loadLocal = async (id, localFile) => {
    if (!localFile?.url) return null;
    const expected = expectedMd5(localFile.checksum);
    const pendingKey = `${id}:${localFile.url}:${expected || ''}`;
    if (localPending.has(pendingKey)) return localPending.get(pendingKey);
    const task = (async () => {
      try {
        const response = await fetchImpl(localFile.url, {
          headers: { Accept: 'text/plain' }, redirect: 'error', signal: AbortSignal.timeout(3000),
        });
        if (!response.ok) return null;
        const body = (await boundedBody(response, 2 * 1024 * 1024)).toString('utf8');
        if (localFile.stillCurrent && !localFile.stillCurrent()) return null;
        const md5 = createHash('md5').update(body).digest('hex');
        if (expected && md5 !== expected) return null;
        const parsed = parseBeatmapMetadata(body, id, { officialDownload: Boolean(expected && md5 === expected) });
        if (!parsed) return null;
        const metadata = { ...parsed, fileOrigin: 'tosu-local', fileMd5: md5 };
        const checksum = createHash('sha256').update(body).digest('hex');
        const entry = { metadata, checksum, until: now() + 86400000 };
        if (expected) {
          const localKey = `${id}:${expected}`;
          rememberBounded(localFiles, 8, localKey, body);
          rememberBounded(localCache, 240, localKey, entry);
        }
        return { ...entry, body };
      } catch { return null; }
    })();
    localPending.set(pendingKey, task);
    try { return await task; } finally { localPending.delete(pendingKey); }
  };

  const loadRemote = async (id, needFile = false) => {
    const cached = remoteCache.get(id);
    if (cached?.until > now() && (!needFile || !cached.metadata || remoteFiles.has(id))) {
      return cached.metadata ? { ...cached, body: remoteFiles.get(id) ?? null } : null;
    }
    if (remotePending.has(id)) return remotePending.get(id);
    const task = queue.then(async () => {
      const delay = lastRequest + gapMs - now();
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      lastRequest = now();
      try {
        const response = await fetchImpl(`https://osu.ppy.sh/osu/${id}`, {
          headers: { Accept: 'text/plain' }, redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new Error('BEATMAP_UNAVAILABLE');
        const body = (await boundedBody(response, 2 * 1024 * 1024)).toString('utf8');
        const parsed = parseBeatmapMetadata(body, id, { officialDownload: true });
        if (parsed) {
          const md5 = createHash('md5').update(body).digest('hex');
          const metadata = { ...parsed, fileOrigin: 'osu-remote', fileMd5: md5 };
          const checksum = createHash('sha256').update(body).digest('hex');
          const entry = { metadata, checksum, until: now() + 86400000 };
          rememberBounded(remoteFiles, 8, id, body);
          rememberBounded(remoteCache, 240, id, entry);
          return { ...entry, body };
        }
      } catch { /* Missing official metadata remains unknown. */ }
      remoteFiles.delete(id);
      rememberBounded(remoteCache, 240, id, { metadata: null, checksum: null, until: now() + 60000 });
      return null;
    });
    queue = task.catch(() => {});
    remotePending.set(id, task);
    try { return await task; } finally { remotePending.delete(id); }
  };

  return async (id, mod = null, localFile = null) => {
    if (!positiveId(id)) return null;
    if (mod !== null && !TEST_MODS.includes(mod)) return null;
    const needFile = mod !== null;
    if (localFile?.url) {
      const expected = expectedMd5(localFile.checksum);
      if (expected) {
        const localKey = `${id}:${expected}`;
        const cachedLocal = localCache.get(localKey);
        if (cachedLocal?.metadata && cachedLocal.until > now()) {
          const ready = calculationFor(id, cachedLocal, mod);
          if (ready !== undefined) return ready;
          if (localFiles.has(localKey)) return withCalculation(id, { ...cachedLocal, body: localFiles.get(localKey) }, mod);
        }
      }
      const local = await loadLocal(id, localFile);
      if (local) return withCalculation(id, local, mod);
    }
    const cachedRemote = remoteCache.get(id);
    if (cachedRemote?.until > now()) {
      if (!cachedRemote.metadata) return null;
      const ready = calculationFor(id, cachedRemote, mod);
      if (ready !== undefined) return ready;
      if (remoteFiles.has(id)) return withCalculation(id, { ...cachedRemote, body: remoteFiles.get(id) }, mod);
    }
    const remote = await loadRemote(id, needFile);
    if (!remote) return null;
    return withCalculation(id, remote, mod);
  };
}
