import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLocation, serializeState, changeField, changeBan, derive } from '../ui/model.ts';
import type { Session } from '../ui/session.ts';

test('old links retain zero, unknown, hash priority and invalid S11 safeguards', () => {
  const state = parseLocation('?scene=playing&mode=3v3&starA=4', '#scene=map-result&starA=0&starB=unknown&exA=0&banA1=HD&banA2=HD');
  assert.equal(state.scene, 'playing');
  assert.equal(state.mode, '3v3');
  assert.equal(state.seriesA, 0);
  assert.equal(state.seriesB, null);
  assert.equal(state.exA, 0);
  assert.deepEqual(state.banSlots.a, ['HD', 'unknown']);
  assert.deepEqual(parseLocation('', serializeState(state)), state);
  assert.equal(parseLocation('', '#playing').scene, 'playing');
  assert.equal(parseLocation('', '#lead=left').lead, 'left-small');
  assert.equal(parseLocation('', '#mode=2v2&starA=NaN').mode, '4v4');
});

test('EX reduces both teams, excludes Captain/T1, preserves counters and result totals', () => {
  for (const mode of ['3v3', '4v4']) {
    for (const exTeam of ['a', 'b']) {
      const state = parseLocation('', `mode=${mode}&exTeam=${exTeam}&exA=1&exB=0&starA=3`);
      const view = derive(state);
      assert.equal(view.count, mode === '3v3' ? 2 : 3);
      assert.equal(view.players.length, view.count * 2);
      assert.ok(view.players.every(p => !['Captain', 'T1'].includes(p.role)));
      assert.equal(view.resultA, mode === '3v3' ? "670'000" : "970'000");
      assert.equal(view.resultB, mode === '3v3' ? "640'000" : "930'000");
      const result = changeField(state, 'scene', 'map-result');
      assert.equal(result.exA, 1);
      assert.equal(result.exB, 0);
      assert.equal(result.seriesA, 3);
      const tb = changeField(result, 'mapType', 'tb');
      assert.equal(tb.exTeam, 'none');
      assert.equal(derive(tb).count, mode === '3v3' ? 3 : 4);
      assert.equal(changeField(tb, 'exTeam', 'a').exTeam, 'none');
      assert.equal(changeField(tb, 'mapType', 'normal').exTeam, 'none');
    }
  }
});

test('Ban rejection preserves state, permits repeat NM/FM, and stage changes clear invalid stars', () => {
  const state = parseLocation('', 'stage=final&starA=7&starB=0&banA1=HD');
  const duplicate = changeBan(state, 'a', 1, 'HD');
  assert.match(duplicate.feedback, /已阻止 HD/);
  assert.deepEqual(duplicate.state.banSlots.a, ['HD', 'unknown']);
  assert.match(changeBan(state, 'a', 1, 'TB').feedback, /TB 不可 Ban/);
  assert.equal(changeBan(state, 'a', 1, 'empty').state.banSlots.a[1], 'empty');
  for (const mod of ['NM', 'FM']) {
    const first = changeBan(state, 'b', 0, mod).state;
    assert.deepEqual(changeBan(first, 'b', 1, mod).state.banSlots.b, [mod, mod]);
  }
  const group = changeField(state, 'stage', 'group');
  assert.equal(group.seriesA, null);
  assert.equal(group.seriesB, 0);
  assert.equal(derive(group).meta.target, 6);
});

test('Schema v3 poolDisplay derives ban, activePick, used mapResults and open states cleanly without mutating state', async () => {
  const { poolDisplay } = await import('../ui/poolDisplay.ts');
  const s = {
    pool: [
      { id: 'hd1', mod: 'HD', label: 'HD1', beatmapId: 101, title: '', artist: '', difficulty: '' },
      { id: 'nm1', mod: 'NM', label: 'NM1', beatmapId: 102, title: '', artist: '', difficulty: '' },
      { id: 'nm2', mod: 'NM', label: 'NM2', beatmapId: 103, title: '', artist: '', difficulty: '' },
      { id: 'tb1', mod: 'TB', label: 'TB1', beatmapId: 104, title: '', artist: '', difficulty: '' },
    ],
    bans: { a: ['hd1', null] as [string | null, string | null], b: [null, null] as [string | null, string | null] },
    picks: { nm1: { team: 'a' as const, at: '2026-11-01T00:00:00Z', source: 'manual' as const } },
    activePick: { entryId: 'nm2', team: 'b' as const, at: '2026-11-01T00:01:00Z', started: false },
    mapResults: [
      {
        id: 'r1', entryId: 'nm1', beatmapId: 102, mod: 'NM', label: 'NM1', title: '',
        pickedBy: 'a' as const, winner: 'a' as const, exTeam: null, finalScore: null,
        source: 'manual' as const, counted: true, exDeducted: null, at: '2026-11-01T00:02:00Z',
      },
    ],
  };
  const before = structuredClone(s);
  assert.deepEqual(poolDisplay(s, 'hd1'), { status: 'banned', team: 'a' });
  assert.deepEqual(poolDisplay(s, 'nm1'), { status: 'used', team: 'a' });
  assert.deepEqual(poolDisplay(s, 'nm2'), { status: 'picked', team: 'b' });
  assert.deepEqual(poolDisplay(s, 'tb1'), { status: 'open', team: null });
  assert.deepEqual(s, before);

  const controlCss = readFileSync(new URL('../ui/control.css', import.meta.url), 'utf8');
  assert.doesNotMatch(controlCss, /\.desk-startup\s*\{[^}]*display:\s*grid/, 'closed <dialog> must not override UA display:none');
  assert.match(controlCss, /\.desk-startup\[open\]\s*\{[^}]*display:\s*grid/);
});

test('old backend command rejection explains the service update rather than suggesting match corrections', async () => {
  const { commandErrorMessage } = await import('../ui/session.ts');
  assert.match(commandErrorMessage('未知会话命令'), /本机服务尚未更新/);
  assert.doesNotMatch(commandErrorMessage('未知会话命令'), /手动调整/);
  assert.equal(commandErrorMessage('该图已经 Ban'), '该图已经 Ban');
  assert.equal(commandErrorMessage(undefined), '操作未应用');
});

test('fullRoster preserves all team members independently of active playing slot count or EX reductions', () => {
  const state = parseLocation('', 'mode=3v3&exTeam=a&stage=elimination');
  const view = derive(state);
  assert.equal(view.count, 2);
  assert.equal(view.roster('a').length, 2);
  assert.equal(view.fullRoster('a').length, 6);
  assert.equal(view.fullRoster('b').length, 6);
  assert.equal(view.hasRoster('a'), true);
  assert.equal(view.poolName, '淘汰赛图池');
});

test('custom waiting pool shows known rules for its actual BP and configured TB', async () => {
  const { customWaitingPoolRule } = await import('../ui/poolDisplay.ts');
  const rules = (bestOf: number | null, mods: string[], preset: string | null, mode: 'rule' | 'manual' = 'rule') =>
    customWaitingPoolRule({
      match: { bestOf, bpPreset: preset },
      pool: mods.map(mod => ({ mod })),
      bpCursor: { mode },
    } as Session);
  const preset = 'single-ban-alternate';

  assert.equal(rules(null, ['NM'], null), '');
  assert.equal(rules(1, ['NM'], preset), '每队 1 Ban');
  assert.equal(rules(1, ['NM', 'TB'], preset), '每队 1 Ban');
  assert.equal(rules(5, ['NM', 'TB'], preset), '每队 1 Ban · 决胜图 TB');
  assert.equal(rules(5, ['NM', 'TB'], preset, 'manual'), '决胜图 TB');
  assert.equal(rules(5, ['NM', 'TB'], null), '决胜图 TB');
  assert.equal(rules(5, ['NM', 'TB', 'TB'], null), '');
});

test('bottom map card uses concise EX team labels and static non-clipping title ellipsis', () => {
  const redEx = derive(parseLocation('', 'mode=4v4&exTeam=a'));
  const blueEx = derive(parseLocation('', 'mode=4v4&exTeam=b'));
  assert.equal(redEx.exLabel, 'EX · 红队');
  assert.equal(redEx.exTitle, 'EX · 示例A队开启');
  assert.equal(blueEx.exLabel, 'EX · 蓝队');
  assert.equal(blueEx.exTitle, 'EX · 示例B队开启');

  const css = readFileSync(new URL('../ui/broadcast.css', import.meta.url), 'utf8');
  assert.match(css, /\.map-chip\s*\{[^}]*flex-shrink:\s*0;[^}]*white-space:\s*nowrap;/);
  assert.match(css, /\.current-map strong\s*\{[^}]*width:\s*100%;[^}]*line-height:\s*1\.32;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/);
  assert.match(css, /\.map-sub\s*\{[^}]*line-height:\s*1\.3;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/);

  const card = readFileSync(new URL('../ui/components/MapInfoCard.vue', import.meta.url), 'utf8');
  assert.match(card, /:title="view\.exTitle \|\| view\.exLabel"/);
  assert.match(card, /:aria-label="view\.exTitle \|\| view\.exLabel"/);
  assert.doesNotMatch(card, /data-map-rule|mapRule/);
  assert.match(card, /if \(!sameFile\) metadata\.value = null;/);
  assert.match(card, /LOCAL_METADATA_RETRY_MS/);
  assert.match(card, /onLocalMetadataUpdate/);

  const columns = readFileSync(new URL('../ui/components/MapColumns.vue', import.meta.url), 'utf8');
  assert.match(columns, /onLocalMetadataUpdate/);
  assert.match(columns, /view\.value\.liveBeatmap/);
});
