import { createHash } from 'node:crypto';
import { calculateBeatmap, STAR_ENGINE, TEST_MODS } from './beatmap-calculation.js';

const positiveId = value => Number.isSafeInteger(value) && value > 0;

export async function boundedBody(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) throw new Error('BEATMAP_TOO_LARGE');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('BEATMAP_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function parseBeatmapMetadata(body, id, { verifiedChecksum = false, local = false } = {}) {
  if ((!local && !positiveId(id)) || !/^\uFEFF?osu file format v\d+/i.test(body)) return null;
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
  // Legacy or freshly exported files may omit BeatmapID or leave it as 0/-1.
  // Require a verified checksum in that case.
  const missingBeatmapId = metadata.BeatmapID === undefined || ['-1', '0', ''].includes(metadata.BeatmapID);
  if (local) {
    if (!missingBeatmapId) return null;
  } else if (missingBeatmapId ? !verifiedChecksum : Number(metadata.BeatmapID) !== id) return null;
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

// Local files only. The pool queue and HTTP readers share the same content cache.
export function createBeatmapMetadataResolver({ now = Date.now, calculate = calculateBeatmap } = {}) {
  const cache = new Map();
  const pending = new Map();
  return async (id, mod, file) => {
    if (!positiveId(id) || !file || (mod !== null && !TEST_MODS.includes(mod))) return null;
    const key = `${id}:${file.checksum}:${mod}`;
    const cached = cache.get(key);
    if (cached?.until > now()) return cached.value;
    if (pending.has(key)) return pending.get(key);

    const load = async () => {
      const bytes = await file.read();
      const md5 = createHash('md5').update(bytes).digest('hex');
      if (md5 !== file.checksum) throw new Error('CHECKSUM_MISMATCH');
      const body = bytes.toString('utf8');
      const parsed = parseBeatmapMetadata(body, id, { verifiedChecksum: true });
      if (!parsed) throw new Error('INVALID_BEATMAP');
      const metadata = { ...parsed, fileMd5: md5 };
      if (!mod) return metadata;
      const value = await calculate(body, mod);
      if (value.error) console.warn('Beatmap SR', id, mod, STAR_ENGINE, value.error);
      const bpm = metadata.stats.bpm;
      return { ...metadata, calculation: { ...value, bpm: {
        min: bpm.min === null ? null : bpm.min * value.clockRate,
        max: bpm.max === null ? null : bpm.max * value.clockRate,
      } } };
    };
    const task = load().catch(error => {
      console.warn('Beatmap unavailable', id, mod, error.code || error.message);
      return null;
    }).then(value => {
      const complete = value && (!mod || value.calculation.stars !== null);
      if (cache.size >= 240 && !cache.has(key)) cache.delete(cache.keys().next().value);
      cache.set(key, { value, until: now() + (complete ? 86400000 : 60000) });
      pending.delete(key);
      return value;
    });
    pending.set(key, task);
    return task;
  };
}
