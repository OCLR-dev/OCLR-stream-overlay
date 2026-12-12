import { shallowReactive } from 'vue';
import { testModForCategory, type TestMapMetadata } from './mapParameters.ts';

export const MAP_METADATA_RETRY_MS = 5000;
const results = shallowReactive(new Map<string, TestMapMetadata>());
const requests = new Map<string, Promise<TestMapMetadata | null>>();

export function mapFileMetadata(id: number, mod = '') {
  const key = `${id}:${mod}`;
  const pending = requests.get(key);
  if (pending) return pending;
  const request = fetch(`/api/beatmaps/${id}/metadata${mod ? '/' + mod : ''}`, { cache: 'no-store' })
    .then(async response => {
      if (!response.ok) return null;
      const value = await response.json() as TestMapMetadata;
      return value?.beatmapId === id && value.source === 'osu-file' && (!mod || value.calculation?.mod === mod) ? value : null;
    })
    .catch(() => null)
    .finally(() => requests.delete(key));
  requests.set(key, request);
  return request;
}

export function poolMetadata(entry: { beatmapId: number; mod: string }) {
  return results.get(`${entry.beatmapId}:${testModForCategory(entry.mod)}`) ?? null;
}

// The server announces only verified file versions. All three views read
// the same reactive value, including on the first frame of a transition.
export function syncPoolMetadata(files: Record<string, string>) {
  let active = true;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  for (const key of results.keys()) if (!files[key]) results.delete(key);
  for (const [key, version] of Object.entries(files)) {
    const [id, mod] = key.split(':');
    const matches = (value: TestMapMetadata | null | undefined) =>
      value && value.fileMd5 + (value.calculation?.stars == null ? '-partial' : '') === version;
    if (matches(results.get(key))) continue;
    const load = async () => {
      const value = await mapFileMetadata(Number(id), mod);
      if (!active) return;
      if (value && matches(value)) results.set(key, value);
      else timers.set(key, setTimeout(load, MAP_METADATA_RETRY_MS));
    };
    void load();
  }
  return () => {
    active = false;
    for (const timer of timers.values()) clearTimeout(timer);
  };
}
