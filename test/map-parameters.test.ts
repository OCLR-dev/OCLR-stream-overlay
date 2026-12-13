import test from 'node:test';
import assert from 'node:assert/strict';
import { mapParameterDisplay, mapParameterMode, testModForCategory } from '../ui/mapParameters.ts';

const live = { id: 101, stats: { stars: { total: 6.2 }, cs: { converted: 5.2 }, hp: { converted: 7 },
  ar: { converted: 10.3 }, od: { converted: 9.7 }, bpm: { common: 210.5 } }, time: { lastObject: 245000 } };
const original = { beatmapId: 101, source: 'osu-file' as const, title: '', titleUnicode: '', artist: '', artistUnicode: '',
  difficulty: '', mapper: '', length: 240, objects: 500, stats: { cs: 4, hp: 5, ar: 9, od: 8, bpm: { min: 180, max: 180 } } };
const calculated = { ...original, calculation: { mod: 'HR', stars: 6.85, cs: 5.2, hp: 7, ar: 10, od: 10, clockRate: 1, bpm: { min: 180, max: 180 } } };
const values = (display: ReturnType<typeof mapParameterDisplay>) => Object.fromEntries(display.rows.map(row => [row.label, row.value]));

test('unmatched and Showcase displays read matched tosu root stats directly without falling back to official metadata', () => {
  const display = mapParameterDisplay(101, 'tosu', live, calculated, '');
  assert.equal(display.source, 'tosu');
  assert.deepEqual(values(display), { '★': '6.2', CS: '5.2', HP: '7', AR: '10.3', OD: '9.7', BPM: '210.5', TIME: '4:05' });
  assert.ok(mapParameterDisplay(101, 'tosu', null, calculated, '').rows.every(row => row.value === '—'));
});

test('pool categories always use the single official calculation source without recalculating across states', () => {
  for (const category of ['NM', 'HD', 'HR', 'DT', 'FM', 'CA', 'TB']) {
    assert.equal(mapParameterMode(false, category), 'official');
    assert.equal(mapParameterMode(true, category), 'official');
  }
  assert.equal(mapParameterMode(false, ''), 'tosu');
  assert.equal(mapParameterMode(false, null), 'tosu');
  assert.equal(mapParameterMode(true, ''), 'official');

  const display = mapParameterDisplay(101, 'official', live, calculated, 'HR');
  assert.equal(display.source, 'official');
  assert.equal(display.stars, 6.85);
  assert.deepEqual(values(display), { '★': '6.85', CS: '5.2', HP: '7', AR: '10', OD: '10', BPM: '180', TIME: '4:05' });
  for (const metadata of [null, original]) assert.ok(mapParameterDisplay(101, 'official', live, metadata, 'HR').rows.every(row => row.value === '—'));
});

test('old or wrong-map metadata cannot remain on the next map in either parameter mode', () => {
  for (const mode of ['tosu', 'official'] as const) {
    for (const id of [102, null, 0]) {
      const display = mapParameterDisplay(id, mode, live, calculated, 'HR');
      assert.equal(display.source, 'none'); assert.ok(display.rows.every(row => row.value === '—'));
    }
  }
});

test('partial tosu data preserves zero without filling missing converted values from original settings', () => {
  const display = mapParameterDisplay(101, 'tosu', { id: 101, stats: { cs: { converted: 0 }, hp: { converted: null }, ar: { converted: NaN } }, time: { lastObject: 0 } }, calculated, '');
  assert.deepEqual(values(display), { '★': '—', CS: '0', HP: '—', AR: '—', OD: '—', BPM: '—', TIME: '0:00' });
});

test('calculated BPM range and DT playback rate are displayed and mismatched mods stay blank', () => {
  const dt = { ...calculated, calculation: { ...calculated.calculation, mod: 'DT', clockRate: 1.5, bpm: { min: 180, max: 360 } } };
  const display = mapParameterDisplay(101, 'official', live, dt, 'DT');
  assert.equal(values(display).BPM, '180–360');
  assert.equal(values(display).TIME, '2:43');
  assert.ok(mapParameterDisplay(101, 'official', live, calculated, 'DT').rows.every(row => row.value === '—'));
});

test('FM, CA and TB use the NM calculation baseline consistently with mappool cards', () => {
  for (const mod of ['FM', 'CA', 'TB']) {
    assert.equal(testModForCategory(mod), 'NM');
    const nm = { ...calculated, calculation: { ...calculated.calculation, mod: 'NM', stars: 5.4, cs: 4, hp: 5, ar: 9, od: 8 } };
    const display = mapParameterDisplay(101, 'official', live, nm, mod);
    assert.equal(display.source, 'official');
    assert.equal(display.mod, 'NM');
    assert.equal(values(display)['★'], '5.4');
  }
});

test('Showcase only displays local stats for the same checksum', () => {
  const checksum = 'a'.repeat(32);
  const local = { ...live, id: null, checksum };
  assert.equal(mapParameterDisplay(null, 'tosu', local, null, 'TB', checksum).stars, 6.2);
  assert.equal(mapParameterDisplay(null, 'tosu', local, null, 'TB', 'b'.repeat(32)).source, 'none');
  assert.equal(mapParameterDisplay(null, 'tosu', local, null, 'TB').source, 'none');
});
