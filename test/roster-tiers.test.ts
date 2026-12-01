import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionFromTemplate } from '../server/custom-template.js';
import { newCustomSession, transition } from '../server/session/model.js';
import { SessionStore } from '../server/session/store.js';
import { formatRosterInput, parseRosterInput } from '../ui/rosterInput.ts';

test('custom roster settings reject malformed tiers and preserve members with an unknown tier', () => {
  const state = newCustomSession();
  const setRoster = (value: unknown[]) => transition(state, {
    id: 'set-roster', version: state.version, type: 'setting', payload: { field: 'roster', team: 'a', value },
  });
  for (const tier of [-1, 1.5, 101, '1', 'C', '', NaN, Infinity]) {
    assert.throws(() => setRoster([{ name: 'Player', osuId: 1, tier }]), /选手 Tier 无效.*1–100/);
  }
  assert.deepEqual(setRoster([
    { name: 'Legacy', osuId: 1 },
    { name: 'Unknown', osuId: null, tier: null },
  ]).match.teams.a.roster, [{ name: 'Legacy', osuId: 1 }, { name: 'Unknown', osuId: null }]);
});

test('custom template and edited roster tiers survive team renames, disk persistence and reopening', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'custom-match-roster-tier-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'session.json');
  const roster = parseRosterInput('Captain,123,C\nTier100,456,T100\n,789,33\nName only,,1\nLegacy\nUnknown,999,');
  const template = {
    format: 'custom-match-config-v1', title: 'Local cup', stageName: 'Playoffs', bestOf: 7, pool: [],
    teams: { a: { name: 'Red', roster }, b: { name: 'Blue', roster: [] } },
  };
  const store = await SessionStore.open(file, { initialState: () => sessionFromTemplate(template) });
  t.after(() => store.close());
  assert.deepEqual(store.snapshot().session.match.teams.a.roster, roster);

  const editedRoster = parseRosterInput('Captain,123,队长\nTier99,456,tier99\nLegacy');
  await store.command({ id: 'edit-tiers', version: store.state.version, type: 'setting', payload: { field: 'roster', team: 'b', value: editedRoster } });
  await store.command({ id: 'rename', version: store.state.version, type: 'setting', payload: { field: 'team-name', team: 'b', value: 'Blue renamed' } });
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved.match.teams.a.roster, roster);
  assert.deepEqual(saved.match.teams.b.roster, editedRoster);
  const reopened = await SessionStore.open(file);
  t.after(() => reopened.close());
  assert.equal(reopened.state.match.custom, true);
  for (const [team, expected] of [['a', roster], ['b', editedRoster]] as const) {
    const actual = reopened.snapshot().session.match.teams[team].roster;
    assert.deepEqual(actual, expected);
    assert.deepEqual(parseRosterInput(formatRosterInput(actual)), expected);
  }
});
