import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { displayRoster, observedRoomPlayers, playingRoster, rosterMemberPresent, teamRosterSource, tierHue, tierLabel } from '../ui/rosterDisplay.ts';
import type { Envelope, RoomPlayer } from '../ui/session.ts';

const client = (ipcId: number, osuId: number | null, side: 'left' | 'right', name: string | null = `Live ${osuId}`): RoomPlayer => ({ ipcId, osuId, side, name });
const envelope = (ipcState: number, players: RoomPlayer[], status = 'live') => ({ live: { tosu: { status, data: { tourney: { ipcState, players } } } } }) as Envelope;

test('presence follows current positive UIDs in Idle, waiting, Playing and Ranking, not historical arrival flags', () => {
  for (const ipcState of [1, 2, 3, 4]) {
    const sample = envelope(ipcState, [client(0, 42, 'left'), client(1, 0, 'left'), client(4, null, 'right')]);
    const observed = observedRoomPlayers(sample, 'synced');
    assert.equal(observed.length, 1);
    assert.equal(rosterMemberPresent({ osuId: 42 }, observed), true);
    assert.equal(rosterMemberPresent({ osuId: 41 }, observed), false);
    assert.equal(rosterMemberPresent({ osuId: null }, observed), false);
    assert.equal(rosterMemberPresent({ osuId: 0 }, observed), false);
  }
  assert.deepEqual(observedRoomPlayers(envelope(0, [client(0, 42, 'left')]), 'synced'), []);
  assert.deepEqual(observedRoomPlayers(envelope(1, [client(0, 42, 'left')], 'stale'), 'synced'), []);
  assert.deepEqual(observedRoomPlayers(envelope(1, [client(0, 42, 'left')]), 'disconnected'), []);
  assert.deepEqual(observedRoomPlayers(null, 'synced'), []);
  // An empty replacement frame removes the highlight immediately.
  assert.equal(rosterMemberPresent({ osuId: 42 }, observedRoomPlayers(envelope(1, []), 'synced')), false);
});

test('full roster source preserves all registered or manual members independently of playing count', () => {
  const roster = Array.from({ length: 20 }, (_, i) => ({ name: `Member ${i}`, osuId: i + 1, tier: i }));
  const registeredRoster = roster.slice(0, 12);
  assert.equal(teamRosterSource({ id: 'a', name: 'A', roster, registeredRoster }).length, 12);
  assert.equal(teamRosterSource({ id: 'a', name: 'A', roster, registeredRoster: [] }).length, 20);
  assert.equal(teamRosterSource({ id: 'a', name: 'A', roster }).length, 20);
  assert.deepEqual(teamRosterSource(undefined), []);
  const observed = [client(0, 999, 'left')];
  assert.deepEqual(displayRoster('a', teamRosterSource({ id: 'a', name: 'A', roster, registeredRoster }), observed).map(p => p.osuId), registeredRoster.map(p => p.osuId));
  assert.deepEqual(displayRoster('a', teamRosterSource({ id: 'a', name: 'A', roster, registeredRoster: [] }), observed).map(p => p.osuId), roster.map(p => p.osuId));
});

test('display roster prefers the entire saved squad, including name-only members, over live occupants', () => {
  const members = Array.from({ length: 20 }, (_, i) => ({ name: `Saved ${i}`, osuId: i ? i : null, tier: i }));
  const observed = [client(0, 1, 'left', 'Live alias'), client(1, 999, 'left', 'Outsider')];
  const saved = displayRoster('a', members, observed);
  assert.equal(saved.length, 20);
  assert.deepEqual(saved.map(p => p.osuId), members.map(p => p.osuId));
  assert.equal(saved[0]!.name, 'Saved 0');
  assert.equal(saved[0]!.tier, 0);
  assert.equal(saved[1]!.name, 'Saved 1');
  assert.deepEqual(saved.filter(p => p.present).map(p => p.osuId), [1]);
  assert.deepEqual(displayRoster('a', members, []).map(p => p.id), saved.map(p => p.id));
  const nameOnly = displayRoster('a', [{ name: 'Only a name', osuId: null }], observed);
  assert.equal(nameOnly.length, 1);
  assert.equal(nameOnly[0]!.name, 'Only a name');
  assert.equal(nameOnly[0]!.present, false);
});

test('missing saved squad falls back per team to unique current occupants in IPC order, without padding or inferred Tier', () => {
  const observed = [client(5, 55, 'right'), client(2, 22, 'left'), client(4, 44, 'right', ' '), client(0, 11, 'left'), client(1, 11, 'left'), client(3, 0, 'left')];
  observed.push({ ipcId: 6, osuId: 66, name: 'Unassigned', side: null });
  const before = structuredClone(observed);
  const a = displayRoster('a', [], observed);
  const b = displayRoster('b', [], observed);
  assert.deepEqual(observed, before, 'source observations are never sorted in place');
  assert.deepEqual(a.map(p => p.osuId), [11, 22]);
  assert.deepEqual(b.map(p => p.osuId), [44, 55]);
  assert.deepEqual(b.map(p => p.name), ['44', 'Live 55']);
  assert.ok([...a, ...b].every(p => p.present && !p.placeholder && p.tier === undefined));
  assert.deepEqual(displayRoster('a', [{ name: 'Manual', osuId: 99 }], observed).map(p => p.osuId), [99]);
  assert.deepEqual(displayRoster('b', [], observed).map(p => p.osuId), [44, 55]);
  assert.deepEqual(displayRoster('a', [], [observed[0]!]), []);
  assert.deepEqual(displayRoster('a', [], observed.slice().reverse()).map(p => p.id), a.map(p => p.id));
});

test('room fallback vanishes on stale, disconnect, missing frame or zero UID, but saved squad survives', () => {
  const members = [{ name: 'Saved', osuId: 42, tier: 2 }];
  const current = observedRoomPlayers(envelope(1, [client(0, 42, 'left')]), 'synced');
  assert.equal(displayRoster('a', [], current).length, 1);
  for (const observed of [
    observedRoomPlayers(envelope(1, [client(0, 42, 'left')], 'stale'), 'synced'),
    observedRoomPlayers(envelope(1, [client(0, 42, 'left')]), 'disconnected'),
    observedRoomPlayers(envelope(1, [client(0, 0, 'left')]), 'synced'),
    observedRoomPlayers(null, 'synced'),
  ]) {
    assert.deepEqual(displayRoster('a', [], observed), []);
    const saved = displayRoster('a', members, observed);
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.tier, 2);
    assert.equal(saved[0]!.present, false);
  }
});

test('playing clients occupy fixed IPC slots, not roster order, sparse-array order or UID order', () => {
  const observed = [client(5, 55, 'right'), client(2, 22, 'left'), client(3, 33, 'left'), client(0, 11, 'left')];
  const members = [{ name: 'Saved captain', osuId: 22, tier: 0 }, { name: 'Saved T100', osuId: 55, tier: 100 }];
  const a = playingRoster('a', 4, 4, observed, members);
  assert.deepEqual(a.map(p => p.osuId), [11, null, 22, 33]);
  assert.deepEqual(a.map(p => p.id), ['a-1', 'a-2', 'a-3', 'a-4']);
  assert.equal(a[2]!.tier, 0);
  assert.equal(a[1]!.name, null);
  assert.equal(a[1]!.present, false);
  const b = playingRoster('b', 4, 4, observed, members);
  assert.deepEqual(b.map(p => p.osuId), [null, 55, null, null]);
  assert.equal(b[1]!.tier, 100);
  const removed = playingRoster('a', 4, 4, [], members);
  assert.deepEqual(removed.map(p => p.id), a.map(p => p.id));
  assert.ok(removed.every(p => !p.present && p.osuId === null && p.name === null && p.tier === undefined));
});

test('3v3 blue starts at IPC 3; 4v4 EX blue stays at IPC 4 and excludes IPC 3 and 7', () => {
  const all = Array.from({ length: 8 }, (_, ipc) => client(ipc, ipc + 100, ipc < 4 ? 'left' : 'right'));
  assert.deepEqual(playingRoster('a', 4, 3, all, []).map(p => p.osuId), [100, 101, 102]);
  assert.deepEqual(playingRoster('b', 4, 3, all, []).map(p => p.osuId), [104, 105, 106]);
  const three = all.slice(0, 6).map(p => ({ ...p, side: p.ipcId! < 3 ? 'left' as const : 'right' as const }));
  assert.deepEqual(playingRoster('b', 3, 3, three, []).map(p => p.osuId), [103, 104, 105]);
});

test('slot side mismatch and duplicate IPC identities remain unknown; live names do not determine Tier', () => {
  const saved = [{ name: 'Alias', osuId: 42, tier: 3 }];
  assert.equal(playingRoster('a', 4, 4, [client(0, 42, 'right')], saved)[0]!.present, false);
  assert.equal(playingRoster('a', 4, 4, [client(0, 42, 'left'), client(0, 43, 'left')], saved)[0]!.present, false);
  assert.equal(playingRoster('a', 4, 4, [client(0, 42, 'left'), client(0, 43, 'right')], saved)[0]!.present, false);
  const live = playingRoster('a', 4, 4, [client(0, 42, 'left', null), client(1, 43, 'left', 'Alias')], saved);
  assert.equal(live[0]!.name, 'Alias');
  assert.equal(live[0]!.tier, 3);
  assert.equal(live[1]!.tier, undefined);
});

test('Tier labels and colors are metadata, never inferred from slot number or team color', () => {
  assert.equal(tierLabel(), '');
  assert.equal(tierLabel(0), 'Captain');
  assert.equal(tierLabel(1), 'Tier 1');
  assert.equal(tierLabel(100), 'Tier 100');
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(tierHue), [220, 165, 215, 282, 43, 338]);
  assert.ok(Math.abs(tierHue(6) - 105.048) < 1e-6);
  assert.ok(Math.abs(tierHue(100) - 70.8) < 1e-6);
});

test('roster scenes render all members while Playing keeps the original map card without player identities', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const cards = read('ui/components/PlayerRoster.vue');
  assert.match(cards, /props\.playing \? view\.value\.roster\(props.team\) : view\.value\.fullRoster\(props.team\)/);
  assert.doesNotMatch(cards, /length: 8|slice\(0, 8\)/);
  assert.match(cards, /const cardLayout = computed\(\(\) => !props\.playing && players\.value\.length > 0 && players\.value\.length <= 4\)/);
  assert.match(cards, /:data-layout="cardLayout \? 'cards' : 'strips'"/);
  assert.match(cards, /'is-present': player.present/);
  assert.match(cards, /v-if="player.osuId == null" data-default-avatar/);
  const victory = read('ui/components/VictoryScene.vue');
  assert.equal((victory.match(/'is-present': player.present/g) || []).length, 2);
  assert.equal((victory.match(/<TierBadge :tier="player.tier"/g) || []).length, 2);
  const waiting = read('ui/components/WaitingScene.vue');
  assert.doesNotMatch(waiting, /view\.arrived|rosterRole|data-arrival-state/);
  assert.match(waiting, /TierBadge :tier="player.tier"/);
  const arena = read('ui/components/ArenaScene.vue');
  assert.doesNotMatch(arena, /PlayerRoster|playing-rosters|player-avatar|TierBadge/);
  assert.match(arena, /<PovGrid\s*\/>/);
  assert.match(arena, /<MapInfo\s*\/>/);
  const css = read('ui/broadcast.css');
  assert.doesNotMatch(css, /playing-rosters|\.playing-footer\s*(?:>\s*)?\.(?:map-row|current-map|map-sub|map-params)/);
  assert.match(css, /\.map-row\s*\{[^}]*height: var\(--stream-chat-height\);[^}]*margin-top: var\(--stream-chat-top\);/);
  assert.doesNotMatch(read('ui/components/PovGrid.vue'), /player-avatar|TierBadge/);
  assert.match(read('ui/components/OperatorConsole.vue'), /formatRosterInput\(teamRosterSource\(value.match.teams.a\)\)/);
});
