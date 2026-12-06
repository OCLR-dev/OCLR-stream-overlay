import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTosuV2 } from '../src/tosu.js';
import { liveBeatmap } from '../ui/liveScores.ts';
import { mapParameterDisplay } from '../ui/mapParameters.ts';

const stats = { stars: { total: 6 }, cs: { original: 4, converted: 4 }, hp: { original: 5, converted: 5 },
  ar: { original: 8, converted: 10 }, od: { original: 7, converted: 9 }, bpm: { common: 270 } };
const soloRaw = (mods: any = { name: 'DT', number: 64, rate: 1.5 }) => ({
  state: { number: 2, name: 'Playing' },
  beatmap: { id: 101, checksum: 'duration-file', time: { lastObject: 180000 }, stats },
  play: { mods },
  tourney: null,
});
const displayTosu = (data: any) => mapParameterDisplay(101, 'tosu', liveBeatmap({ live: { tosu: { status: 'live', data } } } as any, 'synced'), null, '');
const values = (data: any) => Object.fromEntries(displayTosu(data).rows.map(row => [row.label, row.value]));

test('solo/Showcase DT and NC duration follows actual playback rate once; converted BPM and AR/OD are untouched', () => {
  for (const mods of [{ name: 'DT', number: 64, rate: 1.5 }, { name: 'NFDTv2' }, { number: 576 }, { name: 'NC' }]) {
    const row = values(normalizeTosuV2(soloRaw(mods)));
    assert.equal(row.TIME, '2:00'); assert.equal(row.BPM, '270'); assert.equal(row.AR, '10'); assert.equal(row.OD, '9');
  }
});

test('explicit custom rates override DT defaults; neutral, half-time and invalid rates behave accurately', () => {
  for (const [mods, expected] of [[{ name: 'DT', rate: 1.2 }, '2:30'], [{ name: 'HDHR', rate: 1 }, '3:00'], [{ name: 'HT' }, '4:00']]) {
    assert.equal(values(normalizeTosuV2(soloRaw(mods))).TIME, expected);
  }
  for (const rate of [0, -1, NaN]) assert.equal(values(normalizeTosuV2(soloRaw({ name: 'DT', rate }))).TIME, '—');
});

test('official slot calculation duration uses the verified clock rate only with matching live timing', () => {
  const data = normalizeTosuV2(soloRaw({ name: 'NM', rate: 1 }));
  const map = liveBeatmap({ live: { tosu: { status: 'live', data } } } as any, 'synced');
  const metadata = { beatmapId: 101, source: 'osu-file' as const, title: '', titleUnicode: '', artist: '', artistUnicode: '',
    difficulty: '', mapper: '', length: 180, objects: 400, stats: { cs: 4, hp: 5, ar: 8, od: 7, bpm: { min: 180, max: 180 } },
    calculation: { mod: 'DT', stars: 6, cs: 4, hp: 5, ar: 10, od: 9, clockRate: 1.5, bpm: { min: 270, max: 270 } } };
  const duration = (live: any) => mapParameterDisplay(101, 'official', live, metadata, 'DT').rows.find(row => row.label === 'TIME')!.value;
  assert.equal(duration(map), '2:00'); assert.equal(duration({ ...map, id: 102 }), '—'); assert.equal(duration(null), '—');
});
