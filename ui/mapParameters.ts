export const POOL_CATEGORIES = ['NM', 'HD', 'HR', 'DT', 'EZ', 'HT', 'FL', 'FM', 'CA', 'TB'] as const;
const CALCULATED_MODS = ['NM', 'HD', 'HR', 'DT', 'EZ', 'HT', 'FL'];
export const testModForCategory = (mod: string | null) => {
  if (mod === 'NC') return 'DT';
  return CALCULATED_MODS.includes(mod || '') ? mod! : 'NM';
};
export type ParameterMode = 'official' | 'tosu';
// Matched pool maps always use the server's slot calculation across Ready,
// Playing and Ranking so values stay consistent with mappool cards and never
// recalculate or flicker when a map starts. Unmatched/warmup maps and Showcase
// read tosu's root beatmap stats directly.
export function mapParameterMode(simulated: boolean, category: string | null | undefined): ParameterMode {
  return simulated || Boolean(category && category.trim()) ? 'official' : 'tosu';
}
export interface TestMapMetadata {
  beatmapId: number;
  source: 'osu-file';
  setId?: number | null;
  fileMd5?: string;
  title: string;
  titleUnicode: string;
  artist: string;
  artistUnicode: string;
  difficulty: string;
  mapper: string;
  length: number | null;
  objects: number;
  stats: { cs: number | null; hp: number | null; ar: number | null; od: number | null; bpm: { min: number | null; max: number | null } };
  calculation?: { mod: string; stars: number | null; cs: number; hp: number; ar: number; od: number; clockRate: number;
    bpm: { min: number | null; max: number | null } };
}
interface LiveMapParameters {
  checksum?: string | null;
  id: number | null;
  stats?: null | { stars?: { total?: number | null }; cs?: { converted?: number | null }; hp?: { converted?: number | null };
    ar?: { converted?: number | null }; od?: { converted?: number | null }; bpm?: { common?: number | null }; clockRate?: number | null };
  time?: { lastObject?: number | null };
}
const numeric = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(Number(value.toFixed(2))) : '—';
const duration = (value: number | null | undefined) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  const seconds = Math.floor(value / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};
const playbackDuration = (time: number | null | undefined, rate: number | null | undefined) => {
  if (time === 0) return '0:00';
  if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) return '—';
  // Old snapshots without a rate field keep their existing NM timing contract.
  const speed = rate === undefined ? 1 : rate;
  return typeof speed === 'number' && Number.isFinite(speed) && speed > 0 ? duration(time / speed) : '—';
};

export function mapParameterDisplay(id: number | null, mode: ParameterMode, live: LiveMapParameters | null, metadata: TestMapMetadata | null, category: string | null, checksum?: string) {
  const selected = Number.isSafeInteger(id) && id! > 0;
  const matches = selected ? live?.id === id : checksum && live?.checksum === checksum;
  const map = matches && mode === 'tosu' ? live : null;
  const timing = matches ? live?.time?.lastObject : null;
  const calculationMod = testModForCategory(category);
  const calculated = selected && mode === 'official' && metadata?.beatmapId === id && metadata.source === 'osu-file' && metadata.calculation?.mod === calculationMod ? metadata.calculation : null;
  const range = calculated?.bpm;
  const min = numeric(range?.min); const max = numeric(range?.max);
  return { source: map ? 'tosu' : calculated ? 'official' : 'none', mod: calculated?.mod,
    stars: calculated ? calculated.stars : map?.stats?.stars?.total ?? null, rows: [
    { label: '★', value: calculated ? numeric(calculated.stars) : numeric(map?.stats?.stars?.total) },
    { label: 'CS', value: calculated ? numeric(calculated.cs) : numeric(map?.stats?.cs?.converted) },
    { label: 'AR', value: calculated ? numeric(calculated.ar) : numeric(map?.stats?.ar?.converted) },
    { label: 'OD', value: calculated ? numeric(calculated.od) : numeric(map?.stats?.od?.converted) },
    { label: 'HP', value: calculated ? numeric(calculated.hp) : numeric(map?.stats?.hp?.converted) },
    { label: 'BPM', value: calculated ? min === max ? min : min !== '—' && max !== '—' ? `${min}–${max}` : '—' : numeric(map?.stats?.bpm?.common) },
    { label: 'TIME', value: calculated ? playbackDuration(timing, calculated.clockRate)
      : map ? playbackDuration(timing, map.stats?.clockRate) : '—' },
  ] };
}
