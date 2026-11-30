import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validRosterTier, normalizePublishedRoster, projectPublishedRoster, indexEditionPlayers } from '../server/roster-tiers.js';
import { newSession, transition } from '../server/session/model.js';
import { SessionStore } from '../server/session/store.js';
import { formatRosterInput, parseRosterInput } from '../ui/rosterInput.ts';

const setupPayload = (roster: unknown[]) => ({
  title: 'Tier regression', stage: 'group', mode: '4v4', source: '4x3',
  teams: { a: { name: 'Red', roster }, b: { name: 'Blue', roster: [] } }, pool: [],
});

const setup = (roster: unknown[]) => {
  const state = newSession();
  return transition(state, { id: 'setup-tier-test', version: state.version, type: 'setup', payload: setupPayload(roster) });
};

test('website tiers accept integer captain and tiers 1 through 100, not invalid values', () => {
  for (let tier = 0; tier <= 100; tier++) assert.equal(validRosterTier(tier), true);
  for (const tier of [-1, 0.5, 1.5, 101, NaN, Infinity, '1', 'C', null, undefined]) {
    assert.equal(validRosterTier(tier), false);
    assert.deepEqual(normalizePublishedRoster([{ username: 'Unknown', osuId: 1, tier }]), [{ name: 'Unknown', osuId: 1 }]);
  }
  assert.deepEqual(normalizePublishedRoster([
    { username: 'Captain', osuId: 1, tier: 0 },
    { username: 'High tier', osuId: 2, tier: 100 },
    { username: 'Legacy', osuId: 3 },
  ]), [
    { name: 'Captain', osuId: 1, tier: 0 },
    { name: 'High tier', osuId: 2, tier: 100 },
    { name: 'Legacy', osuId: 3 },
  ]);
});

test('published roster projection keeps tier 100 but never guesses missing or invalid tiers', () => {
  const players = indexEditionPlayers([
    { editionSlug: 's11', osuId: 2, role: 'player', team: { id: 'red' }, tier: 100 },
    { editionSlug: 's11', osuId: 3, role: 'player', team: { id: 'red' }, tier: 101 },
    { editionSlug: 's11', osuId: 4, role: 'coach', team: { id: 'red' }, tier: 3 },
  ], 's11');
  assert.deepEqual(projectPublishedRoster({ id: 'red', captainId: 1, members: [1, 2, 3, 4, 5].map(osuId => ({ username: `P${osuId}`, osuId })) }, players), [
    { name: 'P1', osuId: 1, tier: 0 },
    { name: 'P2', osuId: 2, tier: 100 },
    { name: 'P3', osuId: 3 },
    { name: 'P4', osuId: 4 },
    { name: 'P5', osuId: 5 },
  ]);
});

test('session roster validation rejects malformed tiers without silently dropping them', () => {
  for (const tier of [-1, 1.5, 101, '1', 'C', '', NaN, Infinity]) {
    assert.throws(() => setup([{ name: 'Player', osuId: 1, tier }]), /选手 Tier 无效.*1–100/);
  }
  assert.deepEqual(setup([
    { name: 'Legacy', osuId: 1 },
    { name: 'Unknown', osuId: null, tier: null },
  ]).match.teams.a.roster, [{ name: 'Legacy', osuId: 1 }, { name: 'Unknown', osuId: null }]);
  const state = setup([]);
  assert.throws(() => transition(state, {
    id: 'invalid-tier-setting', version: state.version, type: 'setting',
    payload: { field: 'roster', team: 'a', value: [{ name: 'Player', osuId: 1, tier: 101 }] },
  }), /选手 Tier 无效/);
});

test('editing a manual roster replaces that team’s published snapshot, but a name edit preserves it', () => {
  const initial = newSession();
  const payload = setupPayload([]);
  const published = [{ name: 'Published', osuId: 123, tier: 3 }];
  const website = transition(initial, {
    id: 'website-roster', version: initial.version, type: 'setup',
    payload: { ...payload, provenance: 'oclr-streaming', teams: {
      a: { ...payload.teams.a, registeredRoster: published },
      b: { ...payload.teams.b, registeredRoster: published },
    } },
  });
  const renamed = transition(website, {
    id: 'rename-team', version: website.version, type: 'setting', payload: { field: 'team-name', team: 'a', value: 'Renamed' },
  });
  assert.deepEqual(renamed.match.teams.a.registeredRoster, published);
  const manualRoster = parseRosterInput('Published,123,T100');
  const edited = transition(renamed, {
    id: 'manual-tier', version: renamed.version, type: 'setting', payload: { field: 'roster', team: 'a', value: manualRoster },
  });
  assert.equal(edited.match.provenance, 'manual');
  assert.equal(Object.hasOwn(edited.match.teams.a, 'registeredRoster'), false);
  assert.deepEqual(edited.match.teams.a.roster, manualRoster);
  assert.deepEqual(edited.match.teams.b.registeredRoster, published);
  assert.deepEqual(website.match.teams.a.registeredRoster, published);
});

test('manual tiers survive setup, roster edits, disk persistence, reopen and formatting', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'oclr-roster-tier-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'session.json');
  const store = await SessionStore.open(file);
  t.after(() => store.close());
  const roster = parseRosterInput('Captain,123,C\nTier100,456,T100\n,789,33\nName only,,1\nLegacy\nUnknown,999,');
  await store.command({ id: 'setup-tiers', version: store.state.version, type: 'setup', payload: setupPayload(roster) });
  assert.deepEqual(store.snapshot().session.match.teams.a.roster, roster);
  const editedRoster = parseRosterInput('Captain,123,队长\nTier99,456,tier99\nLegacy');
  await store.command({ id: 'edit-tiers', version: store.state.version, type: 'setting', payload: { field: 'roster', team: 'b', value: editedRoster } });
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved.match.teams.a.roster, roster);
  assert.deepEqual(saved.match.teams.b.roster, editedRoster);
  const reopened = await SessionStore.open(file);
  t.after(() => reopened.close());
  for (const [team, expected] of [['a', roster], ['b', editedRoster]] as const) {
    const actual = reopened.snapshot().session.match.teams[team].roster;
    assert.deepEqual(actual, expected);
    assert.deepEqual(parseRosterInput(formatRosterInput(actual)), expected);
  }
});
