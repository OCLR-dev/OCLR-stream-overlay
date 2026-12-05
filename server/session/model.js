import { parseBpRule, resolveActor, validBestOf, normalizeWsUrl } from './custom-rules.js';
import { followScene } from './presentation.js';
import { exhibitionOf, fixedSeries, targetOf, seriesOf, validSeries, seriesComplete, canShowWinner, canShowDraw, exhibitionProgress, rulesOf, automaticResultEligible } from './rules.js';
import { migrateSession, synchronizeRecords, settleEx, refundReplayEx } from './records.js';
export { targetOf, seriesOf, seriesComplete, canShowWinner, exhibitionProgress } from './rules.js';
import { randomUUID } from 'node:crypto';

export const SCENES = ['waiting', 'roll', 'mappool', 'playing', 'victory', 'pause'];
const MODS = ['NM', 'HD', 'HR', 'DT', 'FM', 'CA', 'TB'];
const SIDES = ['a', 'b'];
export class SessionRejection extends Error {}
export const requireValue = (ok, message) => { if (!ok) throw new SessionRejection(message); };
const text = (value, max = 160) => typeof value === 'string' && value.length <= max;
const side = value => SIDES.includes(value);
const clone = value => structuredClone(value);

// Ephemeral dependencies belong to one decision, never to the saved state.
const contexts = new WeakMap();
const contextOf = state => {
  const context = contexts.get(state);
  if (!context) throw new Error('MISSING_DECISION_CONTEXT');
  return context;
};
const newId = state => contextOf(state).newId();
const decidedAt = state => contextOf(state).now;

export function newSession({ newId: makeId = randomUUID } = {}) {
  return {
    schema: 2, id: makeId(), version: 0,
    match: { title: 'OCLR S11', edition: null, fixtureId: null, poolId: null, provenance: 'manual',
      stage: 'group', mode: '4v4', source: '4x3',
      teams: { a: { id: null, name: '左队待设置', roster: [] }, b: { id: null, name: '右队待设置', roster: [] } } },
    pool: [], warmup: false, poolMarks: [], poolChoice: null, arrived: { a: false, b: false }, ready: { a: false, b: false },
    roll: { a: null, b: null, winner: null, pickFirst: null, banFirst: null },
    phase: 'arrival', scene: 'waiting', returnScene: null, paused: false, sceneOverride: null, automationVersion: 3,
    auto: { bp: true, scenes: true, results: true, profile: 'unverified', left: '', right: '', mapDebounceMs: 400, rankingDebounceMs: 250 },
    action: null, queue: [], bpFlow: null, emptyBans: { a: [false, false], b: [false, false] }, planVerification: null, bans: { a: [null, null], b: [null, null] }, bpHistory: [],
    selections: {}, results: {}, pendingResults: [], currentSelectionId: null, rules: { type: 'oclr', version: 1 }, rounds: [], currentRoundId: null, incident: null, winner: null, winnerPending: null, seriesAdjustment: { a: 0, b: 0 },
    exRevision: { a: 0, b: 0 }, ex: { team: null, remaining: { a: 2, b: 2 } }, pauseType: 'normal', pauseTimer: null, resumeAt: null,
    history: [], undo: [], commandIds: [],
  };
}

// Upgrade the old implicit global locks only when their origin is known. An
// explicit/ambiguous old hold becomes an explicit pause. Upgrade undo
// domains too, so undo cannot silently reinstall the old defaults or locks.
export function restoreAutomation(state) {
  const legacyScene = draft => draft?.scene === 'map-result' || draft?.returnScene === 'map-result' || draft?.sceneOverride?.scene === 'map-result';
  if (state.automationVersion === 3 && !legacyScene(state) && !(state.undo || []).some(item => legacyScene(item.state))) return state;
  const next = clone(state);
  const upgrade = (draft, trail) => {
    if (draft.scene === 'map-result') draft.scene = 'playing';
    if (draft.returnScene === 'map-result') draft.returnScene = 'playing';
    if (draft.sceneOverride?.scene === 'map-result') draft.sceneOverride.scene = 'playing';
    if (draft.automationVersion === 3) return;
    const cause = [...trail].reverse().find(item => !item.state.locked)?.message;
    const incidental = draft.automationVersion !== 2 && cause && /手动切画面并锁定|已准备本图|人工调整本图|保存本场队伍与图池|已同步本场图池/.test(cause);
    if (draft.locked && incidental) draft.sceneOverride = { scene: draft.scene, until: 'next-match-event' };
    draft.paused = !!draft.paused || draft.scene === 'pause' || (!!draft.locked && !incidental);
    if (draft.paused) draft.returnScene ||= draft.scene === 'pause' ? 'waiting' : draft.scene;
    delete draft.locked;
    draft.sceneOverride ??= null;
    draft.auto.results ??= true;
    if (draft.auto.profile === 'unverified' && !draft.auto.left && !draft.auto.right) {
      draft.auto.bp = true; draft.auto.scenes = true;
    }
    draft.automationVersion = 3;
  };
  const oldTrail = clone(next.undo || []);
  upgrade(next, oldTrail);
  next.undo?.forEach((item, index) => upgrade(item.state, oldTrail.slice(0, index)));
  return next;
}

export function newCustomSession(options = {}) {
  const s = newSession(options);
  Object.assign(s.match, { custom: true, bpPreset: null, title: '自定义赛事 · 待配置', stageName: '', bestOf: null, bpRule: '' });
  s.auto.wsUrl = '';
  s.rules = { type: 'custom', version: 1 };
  return s;
}

export const currentRound = s => s.rounds.find(r => r.id === s.currentRoundId) || null;
export const entryOf = (s, id) => s.pool.find(e => e.id === id);

export function canConfirmReplayFinish(s) {
  const round = currentRound(s);
  if (round?.status !== 'prepared' || !round.replayOf || round.identityUnresolved ||
      s.phase !== 'bp' || s.paused || s.warmup || s.action || !entryOf(s, round.entryId) || seriesComplete(s)) return false;
  const previous = s.rounds.find(attempt => attempt.id === round.replayOf);
  return previous?.status === 'void' && previous.entryId === round.entryId;
}

export function streamingImportNeedsInitialization(s) {
  return !(!s.match.fixtureId && !s.pool.length && !s.rounds.length && !s.bpHistory?.length && !s.action && !s.queue.length &&
    s.phase === 'arrival' && s.scene === 'waiting' && !s.paused && !s.incident && s.roll.a === null && s.roll.b === null && !s.roll.winner && !s.roll.pickFirst && !s.roll.banFirst &&
    !s.poolMarks?.length && SIDES.every(t => !s.bans[t].some(Boolean) && seriesOf(s)[t] === 0));
}
const domain = s => ({ warmup: false, poolMarks: [], poolChoice: null, ...Object.fromEntries(Object.entries(s).filter(([key]) => !['version', 'history', 'undo', 'commandIds'].includes(key))) });

function holdRound(s, kind, reason, source = 'manual') {
  const round = currentRound(s);
  requireValue(round && ['prepared', 'playing', 'ranking'].includes(round.status), '没有待处理本图；已计胜请先撤回本局计胜');
  s.incident = { kind: kind === 'abort' && round.status === 'prepared' ? 'prestart-abort' : kind,
    roundId: round.id, reason, source, at: new Date(decidedAt(s)).toISOString() };
}

// Returning to the ready room cancels only the observed unfinished attempt.
// Preserve the displayed scene, selection, BP, EX and aggregate corrections.
function prepareAbortedRound(s) {
  const round = currentRound(s);
  requireValue(round?.status === 'playing' && round.runId && !round.bpReleased && !s.action, '本局不能自动恢复准备');
  const next = { ...clone(round), id: newId(s), replayOf: round.id, status: 'prepared', winner: null,
    runId: null, finalScore: null, exTeam: s.ex.team };
  for (const key of ['bpReleased', 'bpReleaseHistory', 'resultSource', 'startedBy', 'autoProtected', 'scoreCalculation']) delete next[key];
  delete next.attemptId; delete next.resultId;
  round.status = 'void';
  s.rounds.push(next); s.currentRoundId = next.id; s.phase = 'bp'; s.incident = null;
}

const requireResolved = (s, roundId = s.currentRoundId) => requireValue(!s.incident || s.incident.roundId !== roundId, '本图异常尚未处理，请确认继续本局或由裁判确认重赛');

export function normalizePool(entries) {
  requireValue(Array.isArray(entries) && entries.length <= 120, '图池格式无效（最多 120 条）');
  const ids = new Set();
  return entries.map(entry => {
    requireValue(entry && text(entry.id, 100) && entry.id && !ids.has(entry.id), '图池条目 ID 必须唯一');
    ids.add(entry.id);
    requireValue(Number.isSafeInteger(entry.beatmapId) && entry.beatmapId > 0 && MODS.includes(entry.mod), '谱面 ID 或 mod 无效');
    requireValue(text(entry.label, 24) && entry.label, '请填写图池标签，例如 HD2');
    for (const field of ['title', 'artist', 'difficulty']) requireValue(entry[field] == null || text(entry[field], 300), '谱面文字过长');
    return { id: entry.id, beatmapId: entry.beatmapId, mod: entry.mod, label: entry.label,
      title: entry.title || '', artist: entry.artist || '', difficulty: entry.difficulty || '',
      ...(Number.isSafeInteger(entry.setId) && entry.setId > 0 ? { setId: entry.setId } : {}) };
  });
}

export function comparePoolSlots(a, b) {
  return MODS.indexOf(a.mod) - MODS.indexOf(b.mod) ||
    Number(a.label.slice(a.mod.length)) - Number(b.label.slice(b.mod.length));
}

function normalizeTeams(teams) {
  const result = {};
  for (const team of SIDES) {
    const value = teams?.[team];
    requireValue(value && text(value.name, 300) && value.name.trim(), '请填写双方队名');
    requireValue(value.id == null || text(value.id, 100), '队伍 ID 无效');
    requireValue(Array.isArray(value.roster) && value.roster.length <= 20, '名单格式无效');
    result[team] = { id: value.id || null, name: value.name.trim(), roster: value.roster.map(p => {
      requireValue(p && text(p.name, 80) && p.name.trim(), '选手姓名无效');
      requireValue(p.osuId == null || (Number.isSafeInteger(p.osuId) && p.osuId > 0), '选手 ID 无效');
      requireValue(p.tier == null || (Number.isInteger(p.tier) && p.tier >= 0 && p.tier <= 100), '选手 Tier 无效，请填写 0（队长）或 1–100 的整数，未知请留空');
      return { name: p.name.trim(), osuId: p.osuId ?? null, ...(p.tier == null ? {} : { tier: p.tier }) };
    }) };
  }
  requireValue(!result.a.id || result.a.id !== result.b.id, '左右队伍不能相同');
  return result;
}

function normalizeExhibition(value) {
  requireValue(value && text(value.roundName, 500) && value.roundName.trim() && typeof value.autoResults === 'boolean', '表演赛轮次无效');
  const { series, tiedMapPolicy } = value;
  const bounded = n => Number.isSafeInteger(n) && n >= 1 && n <= 99;
  requireValue(series === null ? tiedMapPolicy === null && !value.autoResults :
    ['require_replay', 'count_as_draw'].includes(tiedMapPolicy) &&
    (series?.type === 'first_to' ? bounded(series.wins) :
      series?.type === 'fixed_maps' && bounded(series.count) && typeof series.allowDraw === 'boolean'), '表演赛赛制无效');
  return { roundName: value.roundName.trim(), tiedMapPolicy, autoResults: value.autoResults,
    series: series === null ? null : series.type === 'first_to' ? { type: series.type, wins: series.wins } :
      { type: series.type, count: series.count, allowDraw: series.allowDraw } };
}

function normalizeAction(s, action) {
  requireValue(action && ['ban', 'pick'].includes(action.kind) && side(action.team), '请明确 BP 动作与行动队伍');
  requireValue(action.kind !== 'ban' || [0, 1].includes(action.slot), 'Ban 槽位无效');
  return { id: newId(s), kind: action.kind, team: action.team, slot: action.kind === 'ban' ? action.slot : null };
}

// Promote an existing action without discarding the one waiting at the cursor.
// A new ID prevents an earlier room-map event from applying to this selection.
function promoteBpAction(s, choice) {
  const matches = action => action && action.kind === choice.kind && action.team === choice.team &&
    (choice.kind !== 'ban' || action.slot === choice.slot);
  let selected = s.action;
  if (!matches(selected)) {
    const index = s.queue.findIndex(matches);
    selected = index < 0 ? {} : s.queue.splice(index, 1)[0];
    if (s.action) s.queue.unshift(s.action);
  }
  s.action = { ...selected, ...normalizeAction(s, choice) };
  s.bpFlow ||= { mode: 'manual' };
}

// The two Roll choices are independent. Only a pristine match is enrolled;
// existing/manual sessions and their undo domains keep their original order.
const bpStarted = s => s.rounds.length > 0 || (s.bpHistory || []).length > 0 || SIDES.some(t => s.bans[t].some(Boolean));
const simplePreset = s => s.match.bpPreset === 'single-ban-alternate';
const banDone = (s, team) => !!s.bans[team][0] || !!s.emptyBans?.[team]?.[0];
const opposite = team => team === 'a' ? 'b' : 'a';
function nextSimpleAction(s, exclude = null) {
  const order = s.bpFlow.banFirst ? [s.bpFlow.banFirst, opposite(s.bpFlow.banFirst)] : SIDES;
  if (!s.bpFlow.openingUnknown && !s.bpFlow.banFirst && !exclude && SIDES.every(t => !banDone(s, t))) return null;
  const missing = !s.bpFlow.openingUnknown && order.find(team => !banDone(s, team) && !(exclude?.kind === 'ban' && exclude.team === team));
  if (missing) return normalizeAction(s, { kind: 'ban', team: missing, slot: 0 });
  if (!side(s.bpFlow.repeatTeam)) return null;
  const team = s.bpFlow.repeatTeam;
  s.bpFlow.repeatTeam = opposite(team);
  return normalizeAction(s, { kind: 'pick', team });
}
function syncSimpleFlow(s) {
  const lastPick = [...s.rounds].reverse().find(r => r.status !== 'void');
  s.bpFlow = { mode: 'rule', preset: 'single-ban-alternate', banFirst: s.roll.banFirst || (s.bpHistory || []).find(h => ['ban', 'empty-ban'].includes(h.kind))?.team || null,
    pickFirst: s.roll.pickFirst, openingUnknown: !!lastPick && !SIDES.every(t => banDone(s, t)),
    repeatTeam: lastPick ? opposite(lastPick.pickedBy) : s.roll.pickFirst };
  s.queue = []; s.action = null;
  const round = currentRound(s);
  // Enrolling an existing selection prepares only its successor. It must not
  // consume a second Pick, revisit unknown opening Bans, or restart the run.
  if (round && ['prepared', 'playing', 'ranking'].includes(round.status) && !round.bpReleased) {
    const next = nextSimpleAction(s); if (next) s.queue.push(next);
  } else s.action = takeBpAction(s);
  if (s.action && ['arrival', 'roll'].includes(s.phase)) s.phase = 'bp';
  return !!s.action;
}
function syncCustomFlow(s) {
  if (simplePreset(s)) {
    if (bpStarted(s)) return false;
    return syncSimpleFlow(s);
  }
  if (bpStarted(s) || s.bpFlow?.mode === 'manual') return false;
  const rule = parseBpRule(s.match.bpRule || '');
  const resolved = rule.map(row => ({ ...row, team: resolveActor(row.actor, s.roll) }));
  s.action = null; s.queue = []; s.bpFlow = null;
  if (!rule.length || resolved.some(row => !row.team)) return false;
  const counts = { a: 0, b: 0 };
  for (const row of resolved) {
    if (row.kind === 'alternate') continue;
    const slot = row.kind === 'ban' ? counts[row.team]++ : null;
    requireValue(slot === null || slot < 2, '现有界面每队支持两个 Ban 槽，请核对规则');
    s.queue.push(normalizeAction(s, { ...row, slot }));
  }
  s.bpFlow = { mode: 'rule', banFirst: s.roll.banFirst, pickFirst: s.roll.pickFirst,
    repeatTeam: resolved.find(row => row.kind === 'alternate')?.team || null };
  s.action = takeBpAction(s);
  if (['arrival', 'roll'].includes(s.phase)) s.phase = 'bp';
  return true;
}
function takeCustomBpAction(s) {
  if (s.bpFlow?.mode === 'rule' && s.bpFlow.preset === 'single-ban-alternate') {
    if (!s.queue.length) { const next = nextSimpleAction(s); if (next) s.queue.push(next); }
    const action = s.queue.shift() || null;
    if (action && !s.queue.length) { const next = nextSimpleAction(s, action); if (next) s.queue.push(next); }
    return action;
  }
  const replenish = () => {
    if (s.queue.length) return;
    if (s.bpFlow?.mode === 'rule') {
      const team = s.bpFlow.repeatTeam;
      if (team) {
        s.queue.push(normalizeAction(s, { kind: 'pick', team }));
        s.bpFlow.repeatTeam = team === 'a' ? 'b' : 'a';
      }
      return;
    }
    if (s.bpFlow?.mode !== 'roll') return;
    const { pickFirst, nextPair } = s.bpFlow;
    s.queue.push(...[pickFirst, pickFirst === 'a' ? 'b' : 'a'].map(team => ({
      ...normalizeAction(s, { kind: 'pick', team }), ordinal: nextPair,
    })));
    s.bpFlow.nextPair++;
  };
  replenish();
  const action = s.queue.shift() || null;
  replenish();
  return action;
}

function syncRollFlow(s) {
  if (s.match.custom) return syncCustomFlow(s);
  if (bpStarted(s) || s.bpFlow?.mode === 'manual' || (!s.bpFlow &&
    (s.action || s.queue.length || s.planVerification || (s.bpFlow === undefined && s.history.some(h => /设置明确 BP|更新明确配置的后续 BP/.test(h.message)))))) return false;
  if (!rulesOf(s).rollReady(s.roll)) {
    if (s.bpFlow?.mode === 'roll') { s.action = null; s.queue = []; s.bpFlow = null; }
    return false;
  }
  const { banFirst, pickFirst } = s.roll;
  if (s.bpFlow?.banFirst === banFirst && s.bpFlow?.pickFirst === pickFirst) return true;
  s.bpFlow = { version: 1, mode: 'roll', banFirst, pickFirst, nextPair: 2 };
  // OCLR S11 rule 8:
  //   Ban 1 (first-Ban team) -> Ban 1 (other) ->
  //   Pick 1 + Pick 2 (first-Pick team, then the other, one map each) ->
  //   Ban 2 (first-Ban team) -> Ban 2 (other) ->
  //   Pick 3 + Pick 4 -> Pick 5 + Pick 6 ... alternating from the first-Pick team
  //   for as long as BP keeps being needed.
  // Keep both Ban rounds in the order when an operator promotes an action.
  // Later Picks are replenished in alternating pairs by takeBpAction.
  // Exhibition Roll only supplies the first Pick; Ban policies remain manual.
  s.queue = rulesOf(s).opening({ banFirst, pickFirst }).map(action => ({ ...normalizeAction(s, action), ...(action.ordinal ? { ordinal: action.ordinal } : {}) }));
  s.action = s.queue.shift();
  if (['arrival', 'roll'].includes(s.phase)) s.phase = 'bp';
  return true;
}

function lastFinishedPickRound(s) {
  const rounds = s.rounds.filter(r => ['playing', 'ranking', 'recorded'].includes(r.status) && r.bpAction?.kind === 'pick');
  return rounds.length ? rounds[rounds.length - 1] : null;
}

// Continue from the last Pick that actually entered play. bpAction is the
// recorded Pick identity, so a later "调整本图 Pick 方" on the round does not
// change the rotation. When no Pick has started yet, use the Roll winner.
function nextPickTeam(s) {
  const last = lastFinishedPickRound(s);
  if (last) return last.bpAction.team === 'a' ? 'b' : 'a';
  return s.bpFlow?.pickFirst || s.roll.pickFirst || null;
}

function resolveBpStartOrder(s) {
  const other = team => team === 'a' ? 'b' : 'a';
  const exhibitionPick = s.bpFlow?.pickFirst || s.roll.pickFirst;
  if (exhibitionOf(s) && side(exhibitionPick)) {
    return { pickFirst: exhibitionPick, banFirst: s.bpFlow?.banFirst || s.roll.banFirst || other(exhibitionPick) };
  }
  if (s.bpFlow?.banFirst && s.bpFlow?.pickFirst) return { banFirst: s.bpFlow.banFirst, pickFirst: s.bpFlow.pickFirst };
  if (s.roll.banFirst && s.roll.pickFirst) return { banFirst: s.roll.banFirst, pickFirst: s.roll.pickFirst };
  const choice = s.poolChoice;
  if (choice?.kind === 'ban') return { banFirst: choice.team, pickFirst: other(choice.team) };
  if (choice?.kind === 'pick') return { banFirst: other(choice.team), pickFirst: choice.team };
  return { banFirst: 'a', pickFirst: 'b' };
}

// Start a BP from a pristine match. The operator's first team choice decides
// which team leads that action; the other team leads the other action.
function startBpFromChoice(s, team, kind) {
  const other = team === 'a' ? 'b' : 'a';
  const banFirst = kind === 'ban' ? team : other;
  const pickFirst = kind === 'pick' ? team : other;
  s.bpFlow = { version: 1, mode: 'roll', banFirst, pickFirst, nextPair: 2 };
  const plan = rulesOf(s).fromChoice({ team, kind, pickFirst: s.roll.pickFirst }).map(action => ({ ...normalizeAction(s, action), ...(action.ordinal ? { ordinal: action.ordinal } : {}) }));
  s.bpFlow.pickFirst = plan.find(action => action.kind === 'pick').team;
  s.action = plan.shift(); s.queue = plan;
  s.poolChoice = { team, kind };
  s.planVerification = null;
  s.phase = 'bp';
  s.scene = 'mappool';
}

function bpPhaseOfAction(action) {
  if (!action) return null;
  if (action.kind === 'ban') return action.slot === 0 ? 'ban1' : 'ban2';
  return (action.ordinal ?? 1) >= 2 ? 'pick2' : 'pick1';
}

function currentBpPhase(s) {
  const round = currentRound(s);
  if (!s.action && round && ['prepared', 'playing'].includes(round.status) && round.bpAction?.kind === 'pick') {
    return bpPhaseOfAction(round.bpAction);
  }
  return bpPhaseOfAction(s.action || s.queue[0] || round?.bpAction || null);
}

function phaseHasRecords(s, phase) {
  if (phase === 'ban1' || phase === 'ban2') {
    const slot = phase === 'ban1' ? 0 : 1;
    return SIDES.some(team => !!(s.bans[team][slot] || s.emptyBans?.[team]?.[slot]));
  }
  const picks = s.rounds.filter(r => r.status !== 'void' && r.bpAction?.kind === 'pick');
  return phase === 'pick1'
    ? picks.some(r => (r.bpAction.ordinal ?? 1) <= 1)
    : picks.some(r => (r.bpAction.ordinal ?? 0) >= 2);
}

const bpActionKey = action => action
  ? `${action.kind}:${action.team}:${action.kind === 'ban' ? action.slot : action.ordinal ?? 1}`
  : '';

function takeBpAction(s) {
  if (s.match.custom) return takeCustomBpAction(s);
  const replenish = () => {
    if (s.bpFlow?.mode !== 'roll' || s.queue.length) return;
    const { nextPair } = s.bpFlow;
    const first = nextPickTeam(s) || s.bpFlow.pickFirst;
    s.queue.push(...rulesOf(s).replenish(first, nextPair).map(action => ({ ...normalizeAction(s, action), ordinal: action.ordinal })));
    s.bpFlow.nextPair++;
  };
  for (;;) {
    replenish();
    const action = s.queue.shift() || null;
    if (action?.kind === 'ban' && (s.bans[action.team][action.slot] || s.emptyBans?.[action.team]?.[action.slot])) continue;
    return action;
  }
}

// End-of-map and awarding a win are deliberately separate. Release once at a
// verified finish; missing totals must not prevent preparing the next map.
function releaseRoundBp(s, round) {
  if (round.bpReleased) return;
  round.bpReleased = true;
  round.bpReleaseHistory = (s.bpHistory || []).length;
  if (round.id === s.currentRoundId && !s.action && entryOf(s, round.entryId)?.mod !== 'TB') s.action = takeBpAction(s);
  if (s.action) s.poolChoice = { team: s.action.team, kind: s.action.kind };
}

function finishRound(s, round, { manual = false } = {}) {
  round.status = 'ranking';
  if (manual) {
    round.resultSource = 'manual-finish';
    round.autoProtected = true;
  }
  releaseRoundBp(s, round);
}

export function bpStopReason(s) {
  if (s.match.custom && !targetOf(s)) return '等待明确奇数 BO；不推断先赢目标';
  if (seriesComplete(s) || s.phase === 'winner') return exhibitionOf(s) ? '表演赛已达到结束条件，请核对最终比分'
    : '比赛已结束，停止 BP；请核对比分并展示 Winner';
  const round = currentRound(s);
  if (!exhibitionOf(s) && round && entryOf(s, round.entryId)?.mod === 'TB') return ['ranking', 'recorded'].includes(round.status) ? 'TB 已结束，等待核对赛果；不推进普通 Pick' : null;
  if (!exhibitionOf(s) && tiebreakerProgress(s).eligible) return '已到决胜比分，请核对赛果并单独准备 TB';
  if (!exhibitionOf(s) && ['roll', 'rule'].includes(s.bpFlow?.mode)) {
    const finished = s.rounds.filter(r => ['ranking', 'recorded'].includes(r.status) && entryOf(s, r.entryId)?.mod !== 'TB').length;
    if (finished >= (s.match.custom && s.match.bestOf === 1 ? 1 : 2 * (targetOf(s) - 1)) || targetOf(s) > 1 && SIDES.every(t => seriesOf(s)[t] === targetOf(s) - 1)) return '常规选图已结束，等待裁判核对赛果与 TB；TB 单独准备';
  }
  return null;
}

export function tiebreakerProgress(s) {
  const target = targetOf(s);
  const score = seriesOf(s);
  const exhibition = exhibitionOf(s);
  const eligible = rulesOf(s).tbEligible(s);
  const round = currentRound(s);
  const active = !!round && round.status !== 'void' && entryOf(s, round.entryId)?.mod === 'TB';
  const unresolved = s.rounds.some(r => ['playing', 'ranking'].includes(r.status) && r.resultSource !== 'series-correction' && !(active && r.id === round.id));
  const reason = !eligible ? exhibition ? '本场无可用的表演赛 TB' : '先核对系列比分与赛制，双方均达到先胜目标减一才准备 TB'
    : s.paused ? '暂停中，返回原画面后再准备 TB'
    : s.incident || unresolved ? '先核对待处理的本图赛果，再准备 TB'
    : round?.status === 'prepared' && !active ? '先作废误准备的普通选图，再单独准备 TB'
    : active && round.status !== 'prepared' ? 'TB 已开始；核对赛果或按裁判决定重赛'
    : active && round.status === 'prepared' ? 'TB 决胜图已准备，等待比赛开始；禁 Ban／EX'
    : !s.pool.some(e => e.mod === 'TB') ? '已到决胜比分，请在比赛配置补齐本场 TB 谱面'
    : exhibition ? '如裁判确认本场使用 TB，点击 TieBreaker 手动准备' : '已到决胜比分，按裁判确认点击 TieBreaker，直接准备本场决胜图';
  return { eligible, active, canPrepare: eligible && !s.paused && !s.incident && !unresolved &&
    (!round || round.status !== 'prepared' || active) && (!active || round.status === 'prepared') && s.pool.some(e => e.mod === 'TB'), reason };
}

function retractionTarget(s, request = {}) {
  const history = s.bpHistory.filter(event => !event.retracted);
  const latest = history.at(-1);
  const round = request.selectionId
    ? s.rounds.find(item => item.selectionId === request.selectionId && item.status !== 'void')
    : request.actionId
      ? s.rounds.find(item => item.status !== 'void' && (item.actionId === request.actionId || history.some(event => event.actionId === request.actionId && event.selectionId === item.selectionId)))
      : !['ban', 'empty-ban'].includes(latest?.kind) && currentRound(s)?.status === 'prepared' ? currentRound(s) : null;
  let events;
  if (round) {
    const linked = history.filter(event => event.selectionId === round.selectionId);
    if (linked.length) events = linked;
    else {
      // Pre-review v2 history had no selection tag. Follow the explicit
      // contiguous replace-pick revisions back to their original Pick.
      let index = history.findLastIndex(event => event.actionId === round.actionId);
      while (index >= 0 && history[index].kind === 'replace-pick') index--;
      events = index >= 0 && history[index].kind === 'pick'
        ? history.slice(index).filter(event => ['pick', 'replace-pick'].includes(event.kind)) : [];
    }
  } else events = history.filter(event => event.actionId === (request.actionId || latest?.actionId));
  const event = events.find(item => ['ban', 'pick', 'empty-ban'].includes(item.kind));
  const matchesRequest = (!request.selectionId || round?.selectionId === request.selectionId) &&
    (!request.actionId || round?.actionId === request.actionId || events.some(item => item.actionId === request.actionId));
  const reason = !matchesRequest ? 'BP 撤回目标已变化，请核对当前动作'
    : !event ? '该 BP 动作不存在或已撤回'
    : !events.includes(latest) || history.slice(history.indexOf(event)).some(item => !events.includes(item)) ? '已有后续 BP，请直接修正目标标记或 Ban 记录，不连带回退'
    : round && (round.status !== 'prepared' || round.replayOf) ? '该 Pick 已开始，请处理对应比赛记录'
    : !round && event.kind === 'pick' ? '该 Pick 已开始或已撤回，请处理对应比赛记录' : null;
  return { canRetract: !reason, reason, actionId: round?.actionId || event?.actionId || null,
    selectionId: round?.selectionId || null, round, event, events };
}

export function bpProgress(s) {
  const round = currentRound(s);
  const stop = bpStopReason(s);
  const { canRetract, reason, actionId, selectionId } = retractionTarget(s);
  const waiting = stop || (s.incident ? '本图异常待核对，BP 暂停推进' : s.paused ? '明确暂停中，返回原画面后继续'
    : round?.status === 'prepared' ? entryOf(s, round.entryId)?.mod === 'TB' ? 'TB 决胜图已准备，等待比赛开始' : `${s.match.teams[round.pickedBy].name}已选图，等待本局开始`
    : round?.status === 'playing' ? '本图进行中，结束后继续 BP'
    : s.match.custom && !s.action && !s.queue.length && simplePreset(s) ? (SIDES.every(t => banDone(s, t)) ? '双方首 Ban 已完成，请选择先 Pick 方' : '请选择先 Ban 方，无需先选谱面')
    : s.match.custom && !s.action && !s.queue.length ? (s.match.bpRule ? s.bpFlow ? '已配置 BP 顺序用尽，等待明确后续或单独 TB' : '等待规则所需的独立先 Ban / 先 Pick' : '等待自定义 BP 顺序，不套用 OCLR 规则') : null);
  return { current: waiting ? null : s.action, next: stop ? null : waiting ? s.action || s.queue[0] || null : s.queue[0] || null,
    retract: { canRetract, reason, actionId, selectionId }, preset: s.match.bpPreset || null, phases: s.match.custom ? (simplePreset(s) ? ['ban1', 'pick1'] : []) : rulesOf(s).phases, waiting, stopped: !!stop, mode: s.bpFlow?.mode || 'legacy', phase: currentBpPhase(s),
    canApply: !waiting && !!s.action, canReplace: !stop && !s.incident && !s.paused && round?.status === 'prepared',
    canStart: !bpStarted(s) && !s.action && !s.queue.length && !s.paused && !s.incident && !seriesComplete(s),
    tiebreaker: tiebreakerProgress(s),
    rollChanged: ['roll', 'rule'].includes(s.bpFlow?.mode) && (s.roll.banFirst !== s.bpFlow.banFirst || s.roll.pickFirst !== s.bpFlow.pickFirst) };
}

function updatePool(s, entries) {
  const pool = normalizePool(entries);
  const used = new Set([...Object.values(s.bans).flat().filter(Boolean), ...s.rounds.filter(r => r.status !== 'void').map(r => r.entryId)]);
  requireValue([...used].every(id => pool.some(e => e.id === id)), '不能删除已 Ban、已选或已打的谱面；其他资料已保留，请先修正相关记录');
  for (const round of s.rounds.filter(r => r.status !== 'void')) {
    requireValue((entryOf(s, round.entryId)?.mod === 'TB') === (pool.find(e => e.id === round.entryId)?.mod === 'TB'), '不能通过图池设置转换普通图与 TB，请先处理本图记录');
  }
  for (const slots of Object.values(s.bans)) {
    const mods = slots.filter(Boolean).map(id => pool.find(e => e.id === id).mod);
    requireValue(!mods.includes('TB') && ['HD', 'HR', 'DT'].every(mod => mods.filter(m => m === mod).length <= 1), '该谱面改动会使现有 Ban 不符合限制，请先修正 Ban');
  }
  const round = currentRound(s);
  const before = entryOf(s, round?.entryId);
  const after = pool.find(e => e.id === round?.entryId);
  if (before && after && (before.beatmapId !== after.beatmapId || before.mod !== after.mod)) {
    if (after.mod === 'TB') { s.ex.team = null; round.exTeam = null; }
  }
  s.pool = pool;
  s.poolMarks = (s.poolMarks || []).filter(mark => pool.some(entry => entry.id === mark.entryId));
}

function available(s, entryId, exceptRoundId) {
  const entry = entryOf(s, entryId);
  requireValue(entry, '该条目不在本场图池中');
  requireValue(!SIDES.some(t => s.bans[t].includes(entryId)), '该图已经 Ban');
  requireValue(!s.rounds.some(r => r.id !== exceptRoundId && r.entryId === entryId && r.status !== 'void'), '该图已选用或已打');
  return entry;
}

function recordBp(s, action, entryId, source, eventId, kind = action.kind) {
  s.bpHistory ||= [];
  s.bpHistory.push({ id: newId(s), matchId: s.id, actionId: action.id, kind,
    team: action.team, slot: action.slot ?? null, action: clone(action),
    selectionId: ['pick', 'replace-pick'].includes(kind) ? currentRound(s).selectionId || `selection:${currentRound(s).id}` : null, entryId, source, eventId, at: new Date(decidedAt(s)).toISOString() });
}

function applyBp(s, entryId, source = 'manual', actionId = s.action?.id, eventId = null) {
  requireResolved(s);
  requireValue(!s.paused && !bpStopReason(s), bpStopReason(s) || '明确暂停中，请先返回原画面');
  requireValue(s.scene !== 'pause' && (source === 'manual' || s.phase === 'bp' || s.scene === 'mappool'), '请先进入 BP');
  const round = currentRound(s);
  requireValue(round?.status !== 'playing', '本图尚未结束，不能执行下一个 BP 动作');
  const replace = source === 'manual' && round?.status === 'prepared' && (!s.action || (source === 'manual' && s.action.kind === 'pick'));
  requireValue(replace || (s.action && s.action.id === actionId), 'BP 动作已改变，请刷新当前动作');
  if (replace) {
    available(s, entryId, round.id);
    requireValue(entryOf(s, entryId).mod !== 'TB' && entryOf(s, round.entryId)?.mod !== 'TB', 'TB 单独准备，不作为普通 Pick 或改图');
    const previousEntryId = round.entryId;
    const previousTeam = round.bpAction?.team || round.pickedBy;
    const pickTeam = s.action?.team || previousTeam;
    // The previous selection is not a result. Keep its team label so the
    // operator can still see what was selected, but only the current round
    // will carry the moving selection marquee.
    if (previousEntryId && previousTeam) {
      s.poolMarks ||= [];
      if (!s.poolMarks.some(mark => mark.entryId === previousEntryId && mark.status === 'picked' && mark.team === previousTeam)) {
        s.poolMarks.push({ entryId: previousEntryId, status: 'picked', team: previousTeam });
      }
    }
    round.entryId = entryId;
    round.source = source;
    round.eventId = eventId;
    if (s.action) {
      round.pickedBy = s.action.team;
      round.actionId = s.action.id;
      round.bpAction = clone(s.action);
      s.action = null;
    }
    recordBp(s, { id: round.actionId, team: round.pickedBy, kind: 'pick' }, entryId, source, eventId, 'replace-pick');
    if (entryOf(s, entryId).mod === 'TB') s.ex.team = null;
    const next = s.queue[0] || null;
    s.poolChoice = next ? { team: next.team, kind: next.kind } : null;
    return '替换本轮准备图';
  }
  const action = s.action;
  requireValue(round?.status !== 'prepared' || (source === 'manual' && action.kind === 'ban' && s.bpFlow?.mode !== 'roll'), '当前图已准备，请等待本局开始，或作废本轮后再执行新动作');
  const entry = available(s, entryId);
  if (action.kind === 'ban') {
    requireValue(entry.mod !== 'TB', 'TB 不可 Ban');
    requireValue(s.bans[action.team][action.slot] === null && !s.emptyBans?.[action.team]?.[action.slot], '该 Ban 槽已有记录，请先修正或撤销');
    requireValue(!['HD', 'HR', 'DT'].includes(entry.mod) || !s.bans[action.team].some(id => entryOf(s, id)?.mod === entry.mod), '同队不能重复 Ban 此 mod（NM/FM 例外）');
    s.bans[action.team][action.slot] = entryId;
  } else {
    requireValue(entry.mod !== 'TB', 'TB 单独准备，不混入普通 Pick 队列');
    const next = { id: newId(s), entryId, pickedBy: action.team, status: 'prepared', winner: null,
      source, actionId: action.id, bpAction: clone(action), eventId, runId: null, finalScore: null, exTeam: null };
    s.rounds.push(next);
    s.currentRoundId = next.id;
    s.ex.team = null;
    s.phase = 'bp';
  }
  recordBp(s, action, entryId, source, eventId);
  s.action = action.kind === 'ban' && round?.status !== 'prepared' ? takeBpAction(s) : null;
  if (s.action) s.poolChoice = { team: s.action.team, kind: s.action.kind };
  else if (action.kind === 'pick') {
    // Once a Pick is prepared, the next queued action becomes the preselection
    // so the team buttons move to the other team immediately. Clicking a map is
    // still guarded below until this round starts/is settled.
    const next = s.queue[0] || null;
    s.poolChoice = next ? { team: next.team, kind: next.kind } : null;
  } else s.poolChoice = null;
  return `${s.match.teams[action.team].name} ${action.kind === 'ban' ? `Ban ${action.slot + 1}` : 'Pick'} ${entry.label}`;
}

function startRound(s, source = 'manual') {
  requireResolved(s);
  const round = currentRound(s);
  requireValue(round?.status === 'prepared', '尚未准备本轮谱面');
  if (entryOf(s, round.entryId)?.mod === 'TB') requireValue(tiebreakerProgress(s).eligible, '系列比分已改变，请先核对决胜比分再开始 TB');
  requireValue(!s.action, '当前还有 BP 动作，请完成后再开始本局');
  requireValue(!seriesComplete(s), '系列已达到目标，请核对 Winner 或人工修正比分');
  requireValue(!bpStopReason(s), bpStopReason(s));
  round.status = 'playing'; round.runId = newId(s); round.startedBy = source; round.exTeam = s.ex.team;
  if (round.exTeam) round.exMode = s.match.mode;
  delete round.autoProtected;
  s.phase = 'playing'; s.scene = 'playing';
}

// Ranking changes the display; this separately awards the round from validated
// totals. Calling it twice cannot award again. Winner display remains an operator action.
function awardTosuResult(s, roundId, scores) {
  requireResolved(s, roundId);
  const round = s.rounds.find(r => r.id === roundId);
  requireValue(round?.status === 'ranking', '该局已计胜或尚未结算');
  const { left, right } = scores;
  requireValue([left, right].every(n => Number.isSafeInteger(n) && n >= 0) && left !== right, '最终队分缺失或平分，等待人工处理');
  const winner = left > right ? 'a' : 'b';
  requireValue(!seriesComplete(s), '系列已达到目标，等待直播员核对');
  round.finalScore = { a: left, b: right };
  round.status = 'recorded'; round.winner = winner; round.resultSource = 'tosu';
  requireValue(validSeries(s), '系列比分超出赛制范围，请核对');
}

function leaveInvalidWinner(s) {
  s.winner = null; s.winnerPending = null;
  if (s.phase === 'winner') {
    s.phase = 'bp'; s.scene = currentRound(s) ? 'playing' : 'mappool';
  }
}

function applyCommand(s, command) {
  const p = command.payload || {};
  switch (command.type) {
    case 'warmup': {
      requireValue(typeof p.enabled === 'boolean', 'Warm-up 开关无效');
      s.warmup = p.enabled;
      return p.enabled ? '热身显示已开启' : '热身显示已关闭';
    }
    case 'retract-bp': {
      const target = retractionTarget(s, p);
      requireValue(target.canRetract, target.reason);
      const { events, round, event } = target;
      if (round) {
        round.status = 'void'; s.currentRoundId = null; s.ex.team = null;
      } else {
        s.bans[event.team][event.slot] = null; s.emptyBans[event.team][event.slot] = false;
      }
      if (s.action) s.queue.unshift(s.action);
      const action = round?.bpAction || event.action || event;
      s.action = { ...action, id: newId(s), kind: action.kind === 'empty-ban' ? 'ban' : action.kind };
      for (const item of events) item.retracted = true;
      s.poolMarks = s.poolMarks.filter(mark => !events.some(item => item.entryId === mark.entryId && item.team === mark.team &&
        mark.status === (item.kind === 'ban' ? 'banned' : 'picked')));
      s.phase = 'bp';
      return '已撤回指定 BP，等待明确选图';
    }
    case 'map-mark': {
      const entry = entryOf(s, p.entryId);
      requireValue(entry?.mod !== 'TB' || p.status === 'open', 'TB 不可 Ban，也不归属普通 Pick；请单独准备 TB');
      requireValue(entry && ['open', 'banned', 'picked'].includes(p.status), '请选择谱面及 Ban / Pick 标记');
      requireValue(p.status === 'open' ? p.team === null : side(p.team), '请选择标记队伍');
      s.poolMarks = (s.poolMarks || []).filter(mark => mark.entryId !== entry.id);
      s.poolMarks.push({ entryId: entry.id, status: p.status, team: p.team });
      return p.status === 'open' ? `已清除 ${entry.label} 的图池标记` : `已标记 ${s.match.teams[p.team].name} ${p.status === 'banned' ? 'Ban' : 'Pick'} ${entry.label}`;
    }
    case 'clear-pool-marks': {
      const entries = s.pool.filter(entry => entry.mod !== 'TB');
      const visible = entries.filter(entry => {
        const mark = (s.poolMarks || []).find(item => item.entryId === entry.id);
        if (mark) return mark.status !== 'open';
        if (SIDES.some(team => s.bans[team].includes(entry.id))) return true;
        return s.rounds.some(round => round.entryId === entry.id && round.status !== 'void');
      });
      requireValue(visible.length, '当前没有图池标记');
      s.poolMarks = entries.map(entry => ({ entryId: entry.id, status: 'open', team: null }));
      return `已清除全部图池标记（${visible.length} 项）`;
    }
    case 'choose-pool-map': {
      const explicit = p.team !== undefined || p.kind !== undefined;
      if (explicit) applyCommand(s, { type: 'select-bp-action', payload: { team: p.team, kind: p.kind } });
      const choice = s.poolChoice;
      requireValue(choice && side(choice.team) && ['ban', 'pick'].includes(choice.kind), '先选择队伍的 Ban／Pick，或直接选择谱面后再点击动作');
      const round = currentRound(s);
      const entry = entryOf(s, p.entryId);
      const mark = () => applyCommand(s, { type: 'map-mark', payload: { entryId: p.entryId, status: choice.kind === 'ban' ? 'banned' : 'picked', team: choice.team } });
      const occupied = SIDES.some(t => s.bans[t].includes(p.entryId)) || s.rounds.some(r => r.entryId === p.entryId && r.status !== 'void' && !(r.id === round?.id && r.status === 'prepared'));
      const unavailable = s.paused || s.incident || seriesComplete(s) || s.phase === 'winner' || round?.status === 'playing' || occupied;
      if (explicit) {
        requireValue(targetOf(s), '请先设置本场 BO，再记录 Ban／Pick');
        requireValue(entry && entry.mod !== 'TB', '普通 Ban／Pick 请选择图池内的非 TB 谱面');
        requireValue(!unavailable, '当前无法记录此 Ban／Pick。只需改画面时，请展开图池纠错修改播出标记');
      }
      if (unavailable) return `${mark()}（比赛记录保留）`;
      if (!targetOf(s) || entry?.mod === 'TB') return mark();
      if (choice.kind === 'pick') {
        const message = applyCommand(s, { type: 'prepare-round', payload: { entryId: p.entryId, pickedBy: choice.team } });
        mark();
        return message;
      }
      if (round?.status !== 'prepared' && s.action?.kind === 'ban' && s.action.team === choice.team && !bpStopReason(s)) {
        const message = applyBp(s, p.entryId);
        mark();
        return message;
      }
      requireValue(!explicit, '当前不能记录该队 Ban，请核对已准备的本局和 Ban 槽');
      return mark();
    }
    case 'prepare-round': {
      requireValue(!('ifCurrentRoundId' in p) || p.ifCurrentRoundId === s.currentRoundId, '本局已切换，请在最新轮次重新修改');
      const isTb = entryOf(s, p.entryId)?.mod === 'TB';
      requireValue(isTb || side(p.pickedBy), '请选择本局选图队伍');
      requireResolved(s);
      requireValue(!s.paused && !seriesComplete(s), '暂停中或比赛已结束，不能准备新图');
      const round = currentRound(s);
      requireValue(round?.status !== 'playing', '本图尚未结束，不能准备下一图');
      if (entryOf(s, p.entryId)?.mod === 'TB') {
        requireValue(p.tiebreaker === true, '请明确使用单独的 TB 准备');
        const progress = tiebreakerProgress(s);
        requireValue(progress.canPrepare, progress.reason);
        available(s, p.entryId, round?.status === 'prepared' ? round.id : undefined);
        if (round?.status === 'prepared') {
          round.entryId = p.entryId; round.pickedBy = null; round.exTeam = null; s.ex.team = null;
          return '已更换 TB 决胜图，等待比赛开始';
        }
        const next = { id: newId(s), entryId: p.entryId, pickedBy: null, status: 'prepared', winner: null,
          source: 'manual-tb', actionId: null, eventId: null, runId: null, finalScore: null, exTeam: null };
        if (s.action) s.queue.unshift(s.action);
        s.action = null; s.rounds.push(next); s.currentRoundId = next.id; s.ex.team = null; s.phase = 'bp';
        return '人工确认当前 TB，单独准备（禁 EX，不补录此前 BP）';
      }
      if (round?.status === 'prepared') {
        const owner = round.bpAction?.kind === 'pick' ? round.bpAction.team : round.pickedBy;
        if (p.pickedBy !== owner) {
          // The previous selection is not settled. Prefer the queued Pick for
          // this team; if the operator picks out of turn, fall back to a fresh
          // Pick with the same ordinal instead of rejecting the selection.
          const index = s.queue.findIndex(action => action.kind === 'pick' && action.team === p.pickedBy);
          const nextAction = index >= 0
            ? s.queue.splice(index, 1)[0]
            : { ...normalizeAction(s, { kind: 'pick', team: p.pickedBy }), ordinal: round.bpAction?.ordinal ?? 1 };
          s.action = nextAction;
          applyBp(s, p.entryId);
          round.pickedBy = p.pickedBy;
          return `已改由${s.match.teams[p.pickedBy].name}选图 ${entryOf(s, p.entryId).label}；原选图保留标记，等待本局开始`;
        }
        if (s.action) s.queue.unshift(s.action);
        s.action = null;
        applyBp(s, p.entryId);
        round.pickedBy = p.pickedBy;
        return `已替换本图 ${entryOf(s, p.entryId).label}，保留原 Pick 次数与后续顺序`;
      }
      // The legacy preparation API follows the same promotion rule as the pool.
      // A match without a known order still stays manual, without invented BP.
      if (s.match.custom && !s.bpFlow) s.bpFlow = simplePreset(s) ? { mode: 'rule', repeatTeam: opposite(p.pickedBy) } : { mode: 'manual' };
      promoteBpAction(s, { kind: 'pick', team: p.pickedBy });
      applyBp(s, p.entryId);
      return `已准备本图 ${entryOf(s, p.entryId).label}，等待比赛开始`;
    }
    case 'wait-result': {
      const round = currentRound(s);
      requireValue(round && ['playing', 'ranking', 'recorded'].includes(round.status), '本局尚未开始');
      if (round.status === 'recorded') applyCommand(s, { type: 'retract-result', payload: { roundId: round.id, reason: p.reason } });
      requireValue(['player-disconnect', 'spectator'].includes(p.kind) && text(p.reason) && p.reason.trim(), '请选择现场情况');
      holdRound(s, p.kind, p.reason);
      return `本图暂不加分，保留本局记录：${p.reason}`;
    }
    case 'referee-replay': {
      const round = currentRound(s);
      requireValue(round, '没有当前谱面');
      if (round.status === 'recorded') applyCommand(s, { type: 'retract-result', payload: { roundId: round.id, reason: p.reason } });
      return applyCommand(s, { type: 'replay', payload: p });
    }
    case 'incident': {
      requireValue(['abort', 'player-disconnect', 'spectator'].includes(p.kind) && text(p.reason) && p.reason.trim(), '请选择异常类型并填写原因');
      holdRound(s, p.kind, p.reason.trim());
      return `标记本图异常（停止自动推进与计胜）：${p.reason.trim()}`;
    }
    case 'resolve-incident': {
      requireValue(s.incident && s.incident.roundId === s.currentRoundId && text(p.reason) && p.reason.trim(), '请填写本图恢复核对说明');
      requireValue(currentRound(s)?.status !== 'ranking', '本局已进入结算，请填写核对说明后人工记录赛果，或由裁判确认重赛');
      s.incident = null;
      return `确认继续原局（保留选图与本局记录）：${p.reason.trim()}`;
    }
    case 'set-bp-preset': {
      requireValue(s.match.custom && [null, 'single-ban-alternate'].includes(p.value), '请选择有效 BP 流程');
      requireValue(!s.paused && !s.incident, '请先结束暂停或处理本图异常，再接续 BP 流程');
      if (p.value && simplePreset(s) && s.bpFlow?.preset === p.value) return '当前已采用双方各一次 Ban，随后自动交替 Pick；保留当前动作与进度';
      if (p.value) {
        requireValue(!SIDES.some(t => s.bans[t][1] || s.emptyBans?.[t]?.[1]) && !(s.bpHistory || []).some(h => ['ban', 'empty-ban'].includes(h.kind) && h.slot === 1), '已有第二轮 Ban，请先核对或撤销后再采用单轮 Ban 流程');
        s.match.bpPreset = p.value; s.match.bpRule = '';
        syncSimpleFlow(s);
      } else {
        requireValue(!bpStarted(s), 'BP 已开始；请用下一动作纠错，保留已发生记录');
        s.match.bpPreset = null; s.bpFlow = null; s.action = null; s.queue = [];
      }
      return p.value ? '已接续双方各一次 Ban，随后自动交替 Pick；保留已有 Ban、选图、赛果与当前局，未观察到的开场不补造' : '等待明确 BP 规则或下一动作';
    }
    case 'set-bp-rule': {
      requireValue(s.match.custom, '此入口只用于自定义赛事');
      parseBpRule(p.value);
      requireValue(!bpStarted(s) || p.value.trim() === s.match.bpRule, 'BP 已开始；请使用当前动作或后续顺序纠错，或撤销到开始前再修改规则');
      requireValue(!s.match.bpPreset || !bpStarted(s), '当前使用单轮 Ban 流程；已开始时请用下一动作纠错');
      s.match.bpPreset = null;
      s.match.bpRule = p.value.trim();
      syncCustomFlow(s);
      return '已同步自定义 BP 规则；资料不足时等待，绝不套用 OCLR 顺序';
    }
    case 'set-stage': {
      requireValue(!s.match.custom, '阶段无效：自定义赛事请设置阶段名称和 BO');
      requireValue(!exhibitionOf(s), '请先初始化表演赛，再设置正式比赛阶段');
      requireValue(['group', 'elimination', 'final'].includes(p.stage), '比赛阶段无效');
      s.match.stage = p.stage;
      requireValue(SIDES.every(t => seriesOf(s)[t] <= targetOf(s)), '现有系列比分超出该阶段目标，请先校正比分');
      if (s.winner && seriesOf(s)[s.winner] < targetOf(s)) leaveInvalidWinner(s);
      return `更新比赛阶段：${{ group: '小组赛 · BO11', elimination: '淘汰赛 · BO11', final: '决赛 · BO13' }[p.stage]}`;
    }
    case 'setting': {
      const { field, value } = p;
      if (field === 'stageName') { requireValue(s.match.custom && text(value, 80), '阶段名称最多 80 字'); s.match.stageName = value.trim(); }
      else if (field === 'bestOf') {
        requireValue(s.match.custom && (value === null || validBestOf(value)), 'BO 须为 1 到 31 的奇数；不明确时留空');
        requireValue(value !== null || s.rounds.length === 0 && SIDES.every(t => seriesOf(s)[t] === 0), '已有局次或比分，不能清空 BO；可修改明确的奇数 BO');
        s.match.bestOf = value;
        requireValue(!targetOf(s) || SIDES.every(t => seriesOf(s)[t] <= targetOf(s)), '现有系列比分超出新 BO 目标，请先校正比分');
        if (s.winner && seriesOf(s)[s.winner] < targetOf(s)) leaveInvalidWinner(s);
      }
      else if (field === 'title') { requireValue(text(value), '比赛标题最多 160 字'); s.match.title = value; }
      else if (field === 'mode') {
        const exhibition = exhibitionOf(s);
        requireValue((exhibition ? ['1v1', '2v2', '3v3', '4v4'] : ['3v3', '4v4']).includes(value), '常规人数无效');
        if (exhibition && s.match.mode !== value) exhibition.autoResults = false;
        s.match.mode = value;
      }
      else if (field === 'source') { requireValue(['4x3', '16x9'].includes(value), '游戏源比例无效'); s.match.source = value; }
      else if (field === 'team-name' || field === 'roster') {
        requireValue(side(p.team), '请选择对应队伍');
        const teams = clone(s.match.teams);
        if (field === 'team-name') teams[p.team].name = value;
        else teams[p.team].roster = value;
        s.match.teams = normalizeTeams(teams);
        s.match.provenance = 'manual';
      } else if (field === 'pool') { updatePool(s, value); s.match.provenance = 'manual'; }
      else throw new Error('设置字段无效');
      return `已同步${{ stageName: '阶段名称', bestOf: 'BO', title: '比赛标题', mode: '常规人数', source: '游戏源比例', 'team-name': '队名', roster: '队伍名单', pool: '本场图池' }[field]}，保留比赛进度与记录`;
    }
    case 'confirm-room-map': {
      requireValue(p.ifCurrentRoundId === s.currentRoundId && !s.paused && !s.incident &&
        ['ready', 'finished'].includes(p.stage), '请重新核对本局与房间谱面');
      if (p.kind === 'tb') {
        applyCommand(s, { type: 'prepare-round', payload: { entryId: p.entryId, tiebreaker: true } });
      } else {
        const round = currentRound(s);
        requireValue(p.kind === 'pick' && round?.status === 'prepared' && !s.action, '当前没有可修正的准备图');
        const old = round.entryId;
        applyBp(s, p.entryId);
        s.poolMarks = s.poolMarks.filter(mark => mark.entryId !== old && mark.entryId !== p.entryId);
      }
      const round = currentRound(s);
      const label = entryOf(s, round.entryId).label;
      if (p.stage === 'finished') {
        finishRound(s, round, { manual: true });
        return `人工核对 ${label} 已结束，等待记录赛果`;
      }
      return `已确认房间谱面 ${label}，等待本局开始`;
    }
    case 'adjust-round': {
      const round = currentRound(s);
      requireValue(!('ifCurrentRoundId' in p) || p.ifCurrentRoundId === s.currentRoundId, '本局已切换，请在最新轮次重新修改');
      requireValue(round && ['prepared', 'playing', 'ranking'].includes(round.status), '请先选择尚未计胜的本图');
      const entry = available(s, p.entryId, round.id);
      requireValue(entry.mod === 'TB' || side(p.pickedBy), '请选择 Pick 方');
      requireValue((entry.mod === 'TB') === (entryOf(s, round.entryId)?.mod === 'TB'), 'TB 单独准备，不能把普通 Pick 与 TB 相互转换；需要时先撤销本次准备');
      round.entryId = entry.id; round.pickedBy = entry.mod === 'TB' ? null : p.pickedBy;
      if (entry.mod === 'TB') { s.ex.team = null; round.exTeam = null; }
      return `人工调整本图为 ${entry.label}，${entry.mod === 'TB' ? 'TB 决胜图' : `Pick 方 ${s.match.teams[p.pickedBy].name}`}；保留其他自动流程，可撤销`;
    }
    case 'set-roll': {
      for (const team of SIDES) {
        if (p[team] !== undefined) {
          requireValue(p[team] === null || (Number.isSafeInteger(p[team]) && p[team] >= 0), 'Roll 结果必须为实际非负整数或未知');
          s.roll[team] = p[team];
        }
      }
      if (p.winner === undefined && SIDES.some(team => p[team] !== undefined)) {
        const { a, b } = s.roll;
        s.roll.winner = a === null || b === null || a === b ? null : a > b ? 'a' : 'b';
      }
      for (const field of ['winner', 'pickFirst', 'banFirst']) {
        if (p[field] === undefined) continue;
        requireValue(p[field] === null || side(p[field]), '先手归属无效');
        s.roll[field] = p[field];
      }
      const built = syncRollFlow(s);
      if (built && s.match.stage === 'exhibition') {
        return `已记录表演赛 Roll，先选队伍为${s.match.teams[s.roll.pickFirst].name}，默认双方轮流 Pick`;
      }
      return built ? '已同步 Roll，按独立先 Ban / 先 Pick 自动建立 BP 当前动作与后续顺序' : '已同步 Roll 点数与先手，保留当前局、BP 和比分；后续有误可在手动调整中修正';
    }
    case 'import-streaming': {
      requireValue(!s.match.custom, '自定义赛事不接入 OCLR 直播任务');
      requireValue(p.confirmedMatchId === undefined || p.confirmedMatchId === s.id, '比赛已切换，请重新确认后再载入直播任务');
      if (streamingImportNeedsInitialization(s)) {
        requireValue(p.confirmedMatchId === s.id, '请先初始化并存档本场，再使用下一场资料');
        applyCommand(s, { type: 'next-match' });
      }
      p.source = s.match.source; p.stage ??= s.match.stage; p.mode ??= s.match.mode;
    } // fall through: same validated setup transition, guarded atomically above
    case 'update-setup':
    case 'setup': {
      requireValue(!s.match.custom, '自定义赛事禁止导入 OCLR 配置；请逐项设置本场资料');
      if (command.type === 'setup') requireValue(s.rounds.length === 0 && !SIDES.some(t => s.bans[t].some(Boolean)), '已有 BP/赛果，请先准备下一场，避免覆盖比赛记录');
      requireValue(!exhibitionOf(s), '请先初始化表演赛，再更换赛事来源');
      const exhibition = command.type === 'import-streaming' && p.stage === 'exhibition' ? normalizeExhibition(p.exhibition) : null;
      const validStage = exhibition || ['group', 'elimination', 'final'].includes(p.stage);
      const modes = exhibition ? ['1v1', '2v2', '3v3', '4v4'] : ['3v3', '4v4'];
      requireValue(text(p.title) && validStage && modes.includes(p.mode) && ['4x3', '16x9'].includes(p.source), '本场设置无效');
      updatePool(s, p.pool);
      s.match = { title: p.title, edition: p.edition || null, fixtureId: p.fixtureId || null, poolId: p.poolId || null,
        provenance: ['oclr', 'oclr-archive', 'oclr-streaming'].includes(p.provenance) ? p.provenance : 'manual', stage: p.stage, mode: p.mode, source: p.source, teams: normalizeTeams(p.teams),
        ...(exhibition ? { exhibition } : {}) };
      if (exhibition) {
        s.bpFlow = null;
        s.ex = { team: null, remaining: { a: 0, b: 0 } };
      }
      requireValue(SIDES.every(t => seriesOf(s)[t] <= targetOf(s)), '现有比分超出该阶段目标，请先校正比分');
      if (s.winner && seriesOf(s)[s.winner] < targetOf(s)) leaveInvalidWinner(s);
      if (command.type === 'setup' && s.bpFlow?.mode !== 'roll') { s.action = null; s.queue = []; }
      return '保存本场队伍与图池';
    }
    case 'ready':
      requireValue(side(p.team), '就绪队伍无效');
      requireValue(typeof p.ready === 'boolean', '就绪状态无效');
      s.ready[p.team] = p.ready;
      return '更新就绪';
    case 'arrival':
      requireValue(side(p.team) && typeof p.arrived === 'boolean' && typeof p.ready === 'boolean', '到场状态无效');
      requireValue(!p.ready || p.arrived, '未到场不能标记就绪');
      s.arrived[p.team] = p.arrived; s.ready[p.team] = p.ready;
      return '更新到场 / 就绪';
    case 'begin-roll': s.phase = 'roll'; s.scene = 'roll'; return '开始展示 Roll';
    case 'roll': {
      for (const team of SIDES) requireValue(p[team] === null || (Number.isSafeInteger(p[team]) && p[team] >= 0), 'Roll 结果必须为实际非负整数或未知');
      for (const field of ['winner', 'pickFirst', 'banFirst']) requireValue(p[field] === null || side(p[field]), '先手归属无效');
      s.roll = { a: p.a, b: p.b, winner: p.winner, pickFirst: p.pickFirst, banFirst: p.banFirst };
      if (!bpStarted(s)) s.phase = p.enterBp === false ? 'roll' : 'bp';
      s.scene = p.enterBp === false ? 'roll' : 'mappool';
      syncRollFlow(s);
      if (s.match.stage === 'exhibition') return p.enterBp === false ? '展示表演赛 Roll 结果' : '已记录表演赛 Roll，进入图池';
      return p.enterBp === false ? '展示真实 Roll 与独立先手' : '记录真实 Roll 与独立先手，进入 BP';
    }
    case 'bp': s.phase = 'bp'; s.scene = 'mappool'; return '进入 BP（保留比赛记录）';
    case 'select-bp-action': {
      requireValue(side(p.team) && ['ban', 'pick'].includes(p.kind), '请选择下一动作及行动队伍');
      s.poolChoice = { team: p.team, kind: p.kind };
      if (s.paused || s.incident || seriesComplete(s) || s.phase === 'winner' || ['prepared', 'playing'].includes(currentRound(s)?.status)) return '已选择图池标记动作；当前局与比赛记录保留';
      if (s.match.custom) {
        const slots = simplePreset(s) ? [0] : [0, 1];
        const slot = p.kind === 'ban' ? slots.find(slot => !s.bans[p.team][slot] && !s.emptyBans?.[p.team]?.[slot]) : null;
        if (slot === undefined) return '已选择 Ban 标记；该队 Ban 记录已满，仅修改播出标记';
        if (simplePreset(s)) {
          if (p.kind === 'pick' && !SIDES.every(t => banDone(s, t))) {
            // A late-join anchor does not assert that missing Bans happened.
            s.bpFlow = { mode: 'rule', repeatTeam: p.team };
            s.action = normalizeAction(s, { ...p, slot }); s.queue = [normalizeAction(s, { kind: 'pick', team: opposite(p.team) })]; s.phase = 'bp';
            return `从 ${s.match.teams[p.team].name} 当前 Pick 跟随；此前 BP 保持未知`;
          }
          const hasBan = (s.bpHistory || []).some(h => ['ban', 'empty-ban'].includes(h.kind));
          const hasPick = s.rounds.some(r => r.status !== 'void');
          if (p.kind === 'ban' && !hasBan) s.roll.banFirst = p.team;
          if (p.kind === 'pick' && !hasPick) s.roll.pickFirst = p.team;
          const resumePick = s.action?.kind === 'pick' ? s.action.team : s.queue.find(a => a.kind === 'pick')?.team || s.bpFlow?.repeatTeam || s.roll.pickFirst;
          s.bpFlow = { ...s.bpFlow, mode: 'rule', preset: 'single-ban-alternate', banFirst: s.roll.banFirst,
            pickFirst: s.roll.pickFirst, repeatTeam: p.kind === 'pick' ? opposite(p.team) : resumePick };
          s.action = normalizeAction(s, { ...p, slot }); s.queue = [];
          const next = nextSimpleAction(s, s.action); if (next) s.queue.push(next);
        } else {
          if (s.action?.team === p.team && s.action.kind === p.kind && (p.kind !== 'ban' || s.action.slot === slot)) {
            return '已选择当前 BP 动作，等待谱面';
          }
          // Arm one event under the established rule; move a queued match here once.
          // A pending old map event is invalidated by the new action ID in Store.
          const queued = s.queue.findIndex(action => action.team === p.team && action.kind === p.kind && (p.kind !== 'ban' || action.slot === slot));
          const selected = queued < 0 ? {} : s.queue.splice(queued, 1)[0];
          if (s.action) s.queue.unshift(s.action);
          s.action = { ...selected, ...normalizeAction(s, { ...p, slot }) };
          s.bpFlow ||= { mode: 'manual' };
        }
        s.phase = 'bp';
        return `下一动作：${s.match.teams[p.team].name} ${p.kind === 'ban' ? 'Ban' : 'Pick'}；等待新的房间换图，尚未操作谱面`;
      }
      if (!bpStarted(s) && !s.action && !s.queue.length && !s.planVerification && (!s.bpFlow || s.bpFlow.mode === 'legacy')) {
        startBpFromChoice(s, p.team, p.kind);
        return `已从${s.match.teams[p.team].name} ${p.kind === 'ban' ? 'Ban' : 'Pick'} 开始 BP；后续动作自动排列`;
      }
      const slot = p.kind === 'ban' ? [0, 1].find(slot => !s.bans[p.team][slot] && !s.emptyBans?.[p.team]?.[slot]) : null;
      if (slot === undefined) return '已选择 Ban 标记；该队 Ban 记录已满，仅修改播出标记';
      promoteBpAction(s, { ...p, slot });
      s.phase = 'bp';
      return `下一动作：${s.match.teams[p.team].name} ${p.kind === 'ban' ? 'Ban' : 'Pick'}；等待新的房间换图，尚未操作谱面`;
    }
    case 'jump-bp-phase': {
      if (s.match.custom) {
        requireValue(simplePreset(s) && ['ban1', 'pick1'].includes(p.phase), '按已配置的自定义 BP 顺序操作；此流程没有该阶段');
        const progress = bpProgress(s);
        requireValue(!progress.waiting, progress.waiting || '当前无法跳转');
        if (p.phase === 'ban1') {
          requireValue(!bpStarted(s), '该阶段已有记录；请使用撤回或撤销');
          requireValue(side(s.roll.banFirst), '请先明确先 Ban 方');
          syncSimpleFlow(s);
        } else {
          requireValue(side(s.roll.pickFirst), '请先明确先 Pick 方');
          requireValue(!s.rounds.some(r => r.status !== 'void'), 'Pick 已开始；请使用撤回或撤销');
          s.bpFlow = { mode: 'rule', preset: 'single-ban-alternate', openingUnknown: true, banFirst: s.roll.banFirst, pickFirst: s.roll.pickFirst, repeatTeam: s.roll.pickFirst };
          s.queue = []; s.action = takeCustomBpAction(s);
        }
        s.phase = 'bp'; s.scene = 'mappool';
        if (s.action) s.poolChoice = { team: s.action.team, kind: s.action.kind };
        return '已定位到自定义流程的明确阶段；未补造跳过的 Ban/Pick';
      }
      const phases = ['ban1', 'pick1', 'ban2', 'pick2'];
      const labels = { ban1: '第一轮 Ban', pick1: '第一轮 Pick', ban2: '第二轮 Ban', pick2: '第二轮 Pick' };
      requireValue(rulesOf(s).phases.includes(p.phase), '表演赛仅支持 Pick 阶段；BP 阶段无效');
      const progress = bpProgress(s);
      requireValue(!progress.stopped, progress.waiting || '比赛已结束，无法跳转 BP 阶段');
      requireValue(!progress.waiting, progress.waiting || '当前等待本局结束，无法跳转 BP 阶段');
      const currentIndex = phases.indexOf(progress.phase);
      const targetIndex = phases.indexOf(p.phase);
      requireValue(currentIndex < 0 || targetIndex >= currentIndex, '只能跳到当前或之后的阶段；退回已发生的阶段请使用“撤销上一项”');
      const { banFirst, pickFirst } = resolveBpStartOrder(s);
      const pairFirst = p.phase === 'pick2' ? nextPickTeam(s) || pickFirst : pickFirst;
      const plan = rulesOf(s).phasePlan({ phase: p.phase, banFirst, pickFirst, pairFirst }).map(action => ({ ...normalizeAction(s, action), ...(action.ordinal ? { ordinal: action.ordinal } : {}) }));
      const start = plan.shift();
      if (s.action && bpActionKey(s.action) === bpActionKey(start)) return `当前已在${labels[p.phase]}起点；未改动比赛记录`;
      requireValue(!phaseHasRecords(s, p.phase), '该阶段已有记录，不能回到起点；如需退回请使用“撤销上一项”');
      s.action = start;
      s.queue = plan;
      s.bpFlow = { ...(s.bpFlow || {}), version: 1, mode: 'roll', banFirst, pickFirst, nextPair: p.phase === 'pick2' ? 3 : 2 };
      s.poolChoice = { team: start.team, kind: start.kind };
      s.planVerification = null;
      s.phase = 'bp';
      s.scene = 'mappool';
      return `已定位到${labels[p.phase]}起点：${s.match.teams[start.team].name} ${start.kind === 'ban' ? `Ban ${start.slot + 1}` : 'Pick'}；未写入跳过的阶段，可撤销`;
    }
    case 'set-action':
      s.bpFlow = { ...s.bpFlow, mode: 'manual' };
      s.action = p.action === null ? null : normalizeAction(s, p.action);
      if (p.queue !== undefined) {
        requireValue(Array.isArray(p.queue) && p.queue.length <= 40, 'BP 序列过长');
        s.queue = p.queue.map(action => normalizeAction(s, action));
      }
      return '设置明确 BP 动作与后续序列';
    case 'set-plan': {
      s.bpFlow = { ...s.bpFlow, mode: 'manual' };
      requireValue(p.verifiedBy == null || text(p.verifiedBy), '核实来源说明过长');
      requireValue(Array.isArray(p.queue) && p.queue.length <= 40, 'BP 序列过长');
      s.queue = p.queue.map(action => normalizeAction(s, action));
      s.planVerification = p.verifiedBy?.trim() || null;
      if (!s.action && s.queue.length && !bpProgress(s).waiting) {
        s.action = takeBpAction(s);
        if (s.action) {
          s.poolChoice = { team: s.action.team, kind: s.action.kind };
          s.phase = 'bp';
          return '已从手动 BP 队列首项开始，等待选图';
        }
      }
      return `更新明确配置的后续 BP 顺序（不修改当前动作）${s.planVerification ? `：${s.planVerification}` : ''}`;
    }
    case 'apply-bp': {
      const choice = s.action || currentRound(s)?.bpAction || { team: currentRound(s)?.pickedBy, kind: 'pick' };
      const message = applyBp(s, p.entryId, 'manual', p.actionId);
      if (p.updateMark === true && side(choice.team)) {
        applyCommand(s, { type: 'map-mark', payload: { entryId: p.entryId, status: choice.kind === 'ban' ? 'banned' : 'picked', team: choice.team } });
      }
      return message;
    }
    case 'apply-room-map':
      requireValue(s.action, '当前没有已选择的 BP 动作，等待房间换图');
      return applyBp(s, p.entryId, 'room-map', s.action.id, p.eventId || null);
    case 'skip-ban': {
      const progress = bpProgress(s);
      requireValue(progress.canApply && s.action.kind === 'ban' && s.action.id === p.actionId, '当前不是可处理的 Ban，或动作已改变');
      requireValue(text(p.reason) && p.reason.trim(), '请记录裁判确认空 Ban 的原因');
      const action = s.action;
      requireValue(!s.bans[action.team][action.slot] && !s.emptyBans?.[action.team]?.[action.slot], '该 Ban 槽已有记录，请先修正或撤销');
      s.emptyBans ||= { a: [false, false], b: [false, false] };
      s.emptyBans[action.team][action.slot] = true;
      recordBp(s, action, null, 'manual', null, 'empty-ban');
      s.action = takeBpAction(s);
      return `裁判确认 ${s.match.teams[action.team].name} 空 Ban：${p.reason}`;
    }
    case 'correct-ban': {
      requireValue(side(p.team) && [0, 1].includes(p.slot), '请选择队伍及 Ban 1／Ban 2');
      requireValue(p.entryId === null || typeof p.entryId === 'string', '请选择 Ban 谱面、空 Ban 或未确认');
      requireValue(typeof p.empty === 'boolean' && (!p.empty || p.entryId === null), 'Ban 槽位内容无效');
      const before = s.bans[p.team][p.slot];
      const entry = p.entryId === null ? null : entryOf(s, p.entryId);
      if (p.entryId !== null) {
        requireValue(entry && entry.mod !== 'TB', '请选择本场图池中的普通谱面，TB 不可 Ban');
        requireValue(!SIDES.some(team => s.bans[team].some((id, slot) => id === entry.id && (team !== p.team || slot !== p.slot))), '该图已在其他 Ban 槽位中');
        requireValue(!s.rounds.some(round => round.entryId === entry.id && round.status !== 'void'), '该图已选用或已打，不能改为 Ban');
        requireValue(!['HD', 'HR', 'DT'].includes(entry.mod) || !s.bans[p.team].some((id, slot) => slot !== p.slot && entryOf(s, id)?.mod === entry.mod), '同队不能重复 Ban 此 mod（NM/FM 例外）');
      }
      s.bans[p.team][p.slot] = p.entryId;
      s.emptyBans ||= { a: [false, false], b: [false, false] };
      s.emptyBans[p.team][p.slot] = p.empty;
      s.poolMarks = (s.poolMarks || []).filter(mark => mark.entryId !== p.entryId &&
        !(mark.entryId === before && mark.status === 'banned' && mark.team === p.team));
      if (entry) s.poolMarks.push({ entryId: entry.id, status: 'banned', team: p.team });
      return `已修正 ${s.match.teams[p.team].name} Ban ${p.slot + 1}：${entry?.label || (p.empty ? '空 Ban' : '未确认')}；当前局与后续顺序保留`;
    }
    case 'clear-ban':
      requireValue(side(p.team) && [0, 1].includes(p.slot), 'Ban 槽无效');
      requireValue(text(p.reason) && p.reason.trim(), '请填写修正原因');
      s.bans[p.team][p.slot] = null;
      if (s.emptyBans) s.emptyBans[p.team][p.slot] = false;
      return `修正 Ban：${p.reason}`;
    case 'start': startRound(s); return '手动进入 Playing';
    case 'confirm-replay-finished': {
      const round = currentRound(s);
      requireValue(round && p.roundId === round.id && canConfirmReplayFinish(s), '请重新核对当前待开打的同图重赛');
      if (s.incident?.roundId === round.id) s.incident = null;
      finishRound(s, round, { manual: true });
      return `裁判确认 ${entryOf(s, round.entryId).label} 重赛已结束，等待记录赛果`;
    }
    case 'finish-round':
    case 'ranking': {
      const round = p.roundId ? s.rounds.find(item => item.id === p.roundId) : currentRound(s);
      if (command.type === 'finish-round') {
        if (s.incident?.roundId === round?.id) s.incident = null;
      } else requireResolved(s, round?.id);
      requireValue(round && ['playing', 'ranking'].includes(round.status), '没有进行中的轮次');
      if (round.id === s.currentRoundId) s.scene = 'playing';
      finishRound(s, round, { manual: command.type === 'finish-round' });
      return '本图已结束，在 Playing 保留总分（不重复计胜）';
    }
    case 'record-result': {
      const round = s.rounds.find(r => r.id === p.roundId);
      if (s.incident?.roundId === p.roundId) {
        requireValue(text(p.reviewReason) && p.reviewReason.trim(), '本图有异常，请填写核对说明后人工记录赛果');
        if (round) round.finalScore = null;
        s.incident = null;
      }
      requireValue(round && ['playing', 'ranking'].includes(round.status), '该局尚未开始、已记录或已作废');
      const draw = p.winner === null && exhibitionOf(s)?.tiedMapPolicy === 'count_as_draw';
      requireValue(side(p.winner) || (draw && round.status === 'ranking'), '请指定本图胜方；仅允许已结束且赛制允许的本图记为平局');
      const coveredBySeries = round.resultSource === 'series-correction';
      requireValue(coveredBySeries || (fixedSeries(s) ? !seriesComplete(s) : draw || seriesOf(s)[p.winner] < targetOf(s)), '已达到系列目标，请核对比赛记录');
      round.status = 'recorded'; round.winner = p.winner; round.resultSource = 'manual';
      if (coveredBySeries && !draw) s.seriesAdjustment[p.winner]--;
      requireValue(validSeries(s), '系列比分或已完成图数超出范围，请先核对人工系列分校正');
      releaseRoundBp(s, round);
      requireValue(p.keepDisplay === undefined || typeof p.keepDisplay === 'boolean', '赛果显示选项无效');
      if (p.keepDisplay) {
        if (round.id === s.currentRoundId) {
          s.phase = 'bp';
        }
        const outcome = draw ? '平局' : `${s.match.teams[p.winner].name} 胜`;
        return `已记录 ${entryOf(s, round.entryId).label}：${outcome}，系列比分 ${seriesOf(s).a}:${seriesOf(s).b}；保留当前画面`;
      }
      if (round.id === s.currentRoundId) {
        s.phase = 'bp'; s.scene = 'mappool';
      }
      return p.reviewReason ? `异常赛果经人工核对后计胜：${p.reviewReason}` : round.id === s.currentRoundId ? '记录本图结果并更新播出画面' : '补记上一局结果，保留当前轮次与画面';
    }
    case 'correct-result': {
      const round = s.rounds.find(r => r.id === p.roundId);
      const draw = p.winner === null && exhibitionOf(s)?.tiedMapPolicy === 'count_as_draw';
      requireValue(round?.status === 'recorded' && (side(p.winner) || draw) && text(p.reason) && p.reason.trim(), '请指定已记录局、修正结果及原因');
      round.winner = p.winner;
      round.resultSource = 'manual';
      requireValue(validSeries(s), '修正后系列分超出范围，请先核对人工系列分校正');
      leaveInvalidWinner(s);
      return `修正本图结果：${p.reason}`;
    }
    case 'retract-result': {
      const round = s.rounds.find(r => r.id === p.roundId);
      requireValue(round?.status === 'recorded' && text(p.reason) && p.reason.trim(), '请指定已计胜局并填写撤回原因');
      round.status = 'ranking'; round.winner = null; round.resultSource = 'retracted';
      requireValue(SIDES.every(t => seriesOf(s)[t] >= 0), '撤回后系列分低于零，请先核对人工系列分校正');
      leaveInvalidWinner(s);
      return `撤回本图计胜，等待重新记录：${p.reason}`;
    }
    case 'set-series': {
      requireValue(validSeries(s, p), exhibitionOf(s) ? '系列比分须在赛制范围内，固定图数包含已记录平局' : '系列比分须在 0 与赛制目标之间');
      requireValue(text(p.reason) && p.reason.trim(), '请填写系列比分校正原因');
      const old = seriesOf(s);
      const current = currentRound(s);
      const finish = !s.paused && current && ['prepared', 'playing', 'ranking'].includes(current.status) &&
        (current.status === 'ranking' || p.finishRoundId === current.id);
      if (finish) {
        current.status = 'ranking'; current.resultSource = 'series-correction';
        if (s.incident?.roundId === current.id) s.incident = null;
        releaseRoundBp(s, current);
        s.phase = 'bp';
      }
      s.seriesAdjustment = Object.fromEntries(SIDES.map(t => [t, p[t] - s.rounds.filter(r => r.status === 'recorded' && r.winner === t).length]));
      // Explicit operator scores take precedence over all previously received results.
      for (const round of s.rounds) if (['ranking', 'recorded'].includes(round.status)) round.autoProtected = true;
      leaveInvalidWinner(s);
      return `人工校正系列分 ${old.a}:${old.b} → ${p.a}:${p.b}：${p.reason}${finish ? '；本图已按系列比分处理，可继续下一图（未指定单图胜方）' : ''}`;
    }
    case 'replay': {
      const round = currentRound(s);
      requireValue(round && ['prepared', 'playing', 'ranking'].includes(round.status) && text(p.reason) && p.reason.trim(), '请填写未记录本轮的重赛原因；已计胜请先撤回');
      s.incident = null;
      if (round.status === 'prepared') return `比赛尚未开始，保留原选图继续准备（不新增重赛）：${p.reason}`;
      requireValue(round.bpReleaseHistory == null || (s.bpHistory || []).length <= round.bpReleaseHistory, '本图结束后已有新的 BP 记录；请先撤销后续 BP，再确认原图重赛');
      refundReplayEx(s, round);
      const next = { ...clone(round), id: newId(s), replayOf: round.id, status: 'prepared', winner: null, runId: null, finalScore: null };
      delete next.attemptId; delete next.resultId;
      delete next.bpReleased; delete next.bpReleaseHistory;
      delete next.resultSource; delete next.startedBy; delete next.autoProtected; delete next.scoreCalculation;
      round.status = 'void';
      // Ranking may already have exposed the next Pick. Put it back until this
      // selection actually finishes, rather than consuming a second BP action.
      if (s.action) s.queue.unshift(s.action);
      s.rounds.push(next); s.currentRoundId = next.id; s.action = null;
      s.phase = 'bp'; s.scene = 'mappool'; s.ex.team = next.exTeam;
      return `作废并准备独立重赛：${p.reason}`;
    }
    case 'void-round': {
      const round = currentRound(s);
      requireValue(round && round.status !== 'recorded' && text(p.reason) && p.reason.trim(), '请填写未记录本轮的作废原因');
      if (['roll', 'rule'].includes(s.bpFlow?.mode) && round.bpAction) {
        requireValue(round.bpReleaseHistory == null || (s.bpHistory || []).length <= round.bpReleaseHistory, '已有后续 BP，请先撤销后续操作再作废本图');
        if (s.action) s.queue.unshift(s.action);
        s.action = clone(round.bpAction);
      }
      round.status = 'void'; s.currentRoundId = null; s.ex.team = null; s.phase = 'bp'; s.scene = 'mappool';
      s.incident = null;
      return `作废本轮：${p.reason}`;
    }
    case 'ex': {
      requireValue(rulesOf(s).ex, '表演赛不使用 S11 EX 规则');
      requireValue(p.team === null || side(p.team), 'EX 开启方无效');
      requireValue(SIDES.every(t => [0, 1, 2].includes(p.remaining?.[t])), 'EX 剩余次数无效');
      const round = currentRound(s);
      const changingActivation = p.team !== s.ex.team;
      requireValue(!p.team || !changingActivation || (round?.status === 'prepared' && entryOf(s, round.entryId)?.mod !== 'TB'), '仅普通图准备期可以设置 EX，TB 禁 EX');
      requireValue(!p.team || !changingActivation || p.remaining[p.team] > 0, '该队没有 EX 剩余次数');
      for (const team of SIDES) if (p.remaining[team] !== s.ex.remaining[team]) s.exRevision[team]++;
      s.ex = { team: p.team, remaining: { a: p.remaining.a, b: p.remaining.b } };
      if (round?.status === 'prepared') {
        round.exTeam = p.team;
        if (changingActivation) {
          const selection = s.selections[round.selectionId];
          selection.exBaseline = p.team ? { team: p.team, revision: s.exRevision[p.team] } : null;
          if (p.team) selection.consumption = null;
        }
      }
      return `EX 剩余次数：${s.match.teams.a.name} ${p.remaining.a}，${s.match.teams.b.name} ${p.remaining.b}；${p.team ? `${s.match.teams[p.team].name} 本图已开启` : '本图未开启'}`;
    }
    case 'display': {
      const scene = p.scene === 'map-result' ? 'playing' : p.scene;
      requireValue(SCENES.includes(scene) && scene !== 'pause', '显示画面无效');
      if (scene !== 'victory') s.winnerPending = null;
      s.scene = scene; s.sceneOverride = { scene, until: 'next-match-event' };
      return '手动覆盖播出画面，下一有效比赛事件自动接回；数据跟随继续';
    }
    case 'pause': {
      const kind = p.kind === undefined ? 'normal' : p.kind;
      requireValue(['normal', 'technical', 'tactical'].includes(kind), '暂停类型无效');
      s.winnerPending = null;
      if (!s.paused) { s.returnScene = s.scene; s.pauseTimer = null; s.resumeAt = null; }
      s.paused = true; s.scene = 'pause'; s.pauseType = kind;
      return '暂停（保留原阶段和返回位置）';
    }
    case 'pause-timer': {
      requireValue(s.paused && s.scene === 'pause', '请先展示暂停画面');
      if (p.clear === true) {
        requireValue(s.pauseTimer, '当前没有暂停倒计时');
        s.pauseTimer = null;
        return '已清除暂停倒计时';
      }
      requireValue(Number.isSafeInteger(p.seconds) && p.seconds >= 1 && p.seconds <= 3600, '倒计时需在 1 秒到 60 分钟之间');
      s.pauseTimer = { durationSeconds: p.seconds, endsAt: decidedAt(s) + p.seconds * 1000 };
      const clock = `${String(Math.floor(p.seconds / 60)).padStart(2, '0')}:${String(p.seconds % 60).padStart(2, '0')}`;
      return `暂停倒计时已开始：${clock}（到 0 不会自动返回画面）`;
    }
    case 'resume-soon':
      requireValue(s.paused && s.scene === 'pause' && s.returnScene, '请先展示暂停画面');
      s.resumeAt = decidedAt(s) + 10000;
      return '10 秒后自动返回暂停前的画面';
    case 'resume':
      requireValue(s.returnScene, '没有暂停返回位置');
      s.scene = s.returnScene; s.returnScene = null; s.paused = false; s.sceneOverride = null; s.pauseTimer = null; s.resumeAt = null;
      return '恢复暂停前画面';
    case 'auto':
      requireValue(typeof p.bp === 'boolean' && typeof p.scenes === 'boolean', '自动跟随开关无效');
      requireValue(p.results === undefined || typeof p.results === 'boolean', '自动计胜开关无效');
      // Accept old clients' saved fields for compatibility; every live frame
      // replaces them with tosu's actual sides. The console only sends toggles.
      if (p.profile !== undefined) {
        requireValue(['unverified', 'stable-tourney'].includes(p.profile) && text(p.left, 80) && text(p.right, 80), '房间资料格式无效');
        Object.assign(s.auto, { profile: p.profile, left: p.left, right: p.right });
      }
      if (s.match.custom && p.wsUrl !== undefined) s.auto.wsUrl = p.wsUrl === null ? null : normalizeWsUrl(p.wsUrl);
      s.auto = { ...s.auto, bp: p.bp, scenes: p.scenes, results: p.results ?? s.auto.results };
      requireValue(p.locked !== true, '已移除全局人工接管；人工修正直接生效，需要停住自动流程时请明确暂停');
      return '更新自动跟随设置；房间左右队名直接读取 tosu';
    case 'winner': {
      requireResolved(s);
      const draw = p.team === null && canShowDraw(s);
      requireValue(draw || canShowWinner(s, p.team), exhibitionOf(s) ? '赛制结束条件或胜方尚未确认' : '该队尚未达到系列目标');
      s.winner = p.team; s.phase = 'winner'; s.scene = 'victory'; s.winnerPending = null;
      return draw ? '展示人工核对的表演赛平局' : '展示人工核对的 Winner';
    }
    case 'winner-soon': {
      requireResolved(s);
      requireValue(canShowWinner(s, p.team), '该队尚未达到系列目标');
      requireValue(!s.paused, '暂停中不能开始自动确认胜方');
      s.winner = null; s.winnerPending = { team: p.team, endsAt: decidedAt(s) + 5000 };
      s.phase = 'winner'; s.scene = 'victory'; s.sceneOverride = null;
      return `已展示 Winner：5 秒后自动确认 ${s.match.teams[p.team].name} 为胜方`;
    }
    case 'cancel-winner': {
      requireValue(s.winnerPending, '当前没有等待自动确认的胜方');
      s.winnerPending = null;
      return '已取消自动确认；请手动选择胜方';
    }
    case 'clear-records': {
      // Keep the setup the operator typed in (teams, rosters, pool, stage,
      // source, automation), but forget the played series. One undo entry
      // remains the safety net.
      const kept = { schema: s.schema, id: s.id, match: s.match, pool: s.pool, auto: s.auto, automationVersion: s.automationVersion };
      Object.assign(s, {
        warmup: false, poolMarks: [], poolChoice: null, arrived: { a: false, b: false }, ready: { a: false, b: false },
        roll: { a: null, b: null, winner: null, pickFirst: null, banFirst: null },
        phase: 'arrival', scene: 'waiting', returnScene: null, paused: false, sceneOverride: null,
        action: null, queue: [], bpFlow: null, emptyBans: { a: [false, false], b: [false, false] },
        planVerification: null, bans: { a: [null, null], b: [null, null] }, bpHistory: [],
        selections: {}, results: {}, pendingResults: [], currentSelectionId: null, rules: { type: 'oclr', version: 1 }, rounds: [], currentRoundId: null, incident: null, winner: null, winnerPending: null, seriesAdjustment: { a: 0, b: 0 },
        exRevision: { a: 0, b: 0 }, ex: { team: null, remaining: exhibitionOf(s) ? { a: 0, b: 0 } : { a: 2, b: 2 } }, pauseType: 'normal', pauseTimer: null, resumeAt: null,
        history: [], undo: [], commandIds: [],
      });
      Object.assign(s, kept);
      return '已清空比赛记录；保留本场队伍、名单、图池、标题、阶段与自动跟随设置';
    }
    case 'next-match': {
      requireValue(p.keepRoomBinding === undefined || typeof p.keepRoomBinding === 'boolean', '房间连接保留选项无效');
      const fresh = s.match.custom ? newCustomSession(contextOf(s)) : newSession(contextOf(s));
      if (p.keepRoomBinding) {
        requireValue(s.auto.profile === 'stable-tourney' && s.auto.left && s.auto.right, '尚未收到 tosu 房间队名');
        fresh.auto = clone(s.auto);
      }
      Object.assign(s, domain(fresh));
      return p.keepRoomBinding ? '已清空比赛记录，保留房间连接与自动跟随设置；此前赛果不补记' : '准备下一场（上一场保留在操作记录 / 本机存档）';
    }
    default: throw new Error('未知会话命令');
  }
}

export function transition(state, command, { now = Date.now(), newId: makeId = randomUUID } = {}) {
  requireValue(command && text(command.id, 100) && command.id && Number.isSafeInteger(command.version), '命令 ID / 版本无效');
  if (state.commandIds.includes(command.id)) return state;
  requireValue(command.version === state.version, '会话已被其他操作更新，请核对最新状态后重试');
  state = migrateSession(state);
  const next = clone(state);
  contexts.set(next, { now, newId: makeId });
  let message;
  if (command.type === 'undo') {
    const previous = next.undo.pop();
    requireValue(previous, '没有可撤销记录');
    Object.assign(next, previous.state);
    message = `撤销：${previous.message}`;
  } else {
    message = applyCommand(next, command);
    next.undo.push({ state: domain(state), message });
    next.undo = next.undo.slice(-20);
  }
  synchronizeRecords(next);
  settleEx(next, state);
  next.version++;
  next.commandIds.push(command.id); next.commandIds = next.commandIds.slice(-1000);
  next.history.push({ id: command.id, at: new Date(decidedAt(next)).toISOString(), version: next.version, message, source: 'manual',
    ...(command.type === 'winner' ? { changes: [{ type: 'WinnerConfirmed' }] } : {}),
    bp: (next.bpHistory || []).slice((state.bpHistory || []).length) });
  next.history = next.history.slice(-300);
  return next;
}

function automaticTransition(state, mutate, message, eventId, { undo = true, now = Date.now(), newId: makeId = randomUUID } = {}) {
  const next = clone(state);
  contexts.set(next, { now, newId: makeId });
  mutate(next);
  synchronizeRecords(next);
  settleEx(next, state);
  if (undo) { next.undo.push({ state: domain(state), message }); next.undo = next.undo.slice(-20); }
  next.version++;
  next.history.push({ id: eventId, at: new Date(decidedAt(next)).toISOString(), version: next.version, message, source: 'tosu',
    bp: (next.bpHistory || []).slice((state.bpHistory || []).length) });
  next.history = next.history.slice(-300);
  return next;
}

// All machine requests use the same mutation owner as manual commands. Targets
// are captured at observation time; a current pointer never retargets an event.
export function observedTransition(state, operation, message, eventId, options = {}) {
  state = migrateSession(state);
  if (state.commandIds.includes(eventId)) return state;
  requireValue(operation.matchId === state.id && operation.version === state.version, '观测目标或版本已变化');
  if (operation.attemptId) {
    const target = state.rounds.find(round => round.id === operation.attemptId);
    requireValue(target && !target.identityUnresolved, '比赛记录身份无法关联');
    requireValue(operation.runId === undefined || operation.runId === target.runId, '比赛记录已被替代');
  }
  if (operation.type === 'confirm-result' && (seriesComplete(state) || !automaticResultEligible(state, operation.payload.evidence))) return state;
  const next = automaticTransition(state, draft => {
    const p = operation.payload || {};
    const round = operation.attemptId ? draft.rounds.find(item => item.id === operation.attemptId) : null;
    switch (operation.type) {
      case 'bind-room':
        Object.assign(draft.auto, { profile: 'stable-tourney', ...p });
        draft.match.teams.a.name = p.left; draft.match.teams.b.name = p.right;
        break;
      case 'hold':
        requireValue(round.id === draft.currentRoundId, '异常目标已变化');
        holdRound(draft, 'unverified', p.reason, 'tosu'); break;
      case 'recover-spectator':
        requireValue(draft.incident?.roundId === round.id && draft.incident.source === 'tosu', '观战恢复目标已变化');
        draft.incident = null; break;
      case 'abort':
        requireValue(round.id === draft.currentRoundId, '中止目标已变化');
        prepareAbortedRound(draft); break;
      case 'review-result':
        requireValue(round.status === 'recorded' && round.resultSource === 'tosu' && !round.autoProtected, '赛果受人工保护');
        round.status = 'ranking'; round.winner = null; round.resultSource = 'review'; round.finalScore = null;
        holdRound(draft, 'unverified', p.reason, 'tosu'); break;
      case 'confirm-bp':
        requireValue(draft.action?.id === operation.actionId, 'BP 动作已改变');
        draft.phase = 'bp';
        applyBp(draft, p.entryId, 'room-map', operation.actionId, eventId);
        followScene(draft, 'mappool');
        break;
      case 'start-attempt': {
        requireValue(round.id === draft.currentRoundId && !round.identityUnresolved, '比赛开始目标已变化');
        const scene = draft.scene;
        startRound(draft, 'tosu');
        draft.scene = scene;
        followScene(draft, 'playing');
        break;
      }
      case 'finish-attempt':
        requireValue(round.status === 'playing' && !round.autoProtected, '本次比赛不接受自动结束');
        round.status = 'ranking'; round.finalScore = p.scores || null;
        if (['fm-ez-v1', 'ex-slots'].includes(p.scoring?.rule)) round.scoreCalculation = p.scoring;
        releaseRoundBp(draft, round);
        if (round.id === draft.currentRoundId) followScene(draft, 'playing');
        break;
      case 'confirm-result':
        requireValue(!round.autoProtected && !['manual', 'retracted', 'series-correction'].includes(round.resultSource), '赛果受人工保护');
        awardTosuResult(draft, round.id, p.scores);
        if (['fm-ez-v1', 'ex-slots'].includes(p.scoring?.rule)) round.scoreCalculation = p.scoring;
        break;
      case 'room-return':
        requireValue(!round || round.id === draft.currentRoundId && ['prepared', 'ranking', 'recorded'].includes(round.status), '返回房间的比赛目标已变化');
        if (round && !draft.incident) draft.phase = 'bp';
        followScene(draft, 'mappool');
        break;
      case 'scene':
        requireValue(SCENES.includes(p.scene), '显示画面无效');
        followScene(draft, p.scene);
        break;
      case 'resume-deadline':
        requireValue(draft.paused && draft.resumeAt === p.deadline && p.now >= p.deadline, '暂停展示期限已变化');
        draft.scene = draft.returnScene; draft.returnScene = null; draft.paused = false;
        draft.sceneOverride = null; draft.pauseTimer = null; draft.resumeAt = null; break;
      case 'cancel-winner-deadline': draft.winnerPending = null; break;
      case 'winner-deadline':
        requireValue(draft.winnerPending?.endsAt === p.deadline && p.now >= p.deadline, '胜方展示期限已变化');
        applyCommand(draft, { type: 'winner', payload: { team: draft.winnerPending.team } }); break;
      default: throw new Error('未知观测操作');
    }
  }, message, eventId, options);
  next.commandIds.push(eventId); next.commandIds = next.commandIds.slice(-1000);
  next.history.at(-1).changes = operation.type === 'confirm-result'
    ? [{ type: 'ResultConfirmed', attemptId: operation.attemptId, resultId: next.rounds.find(round => round.id === operation.attemptId).resultId,
      winner: next.rounds.find(round => round.id === operation.attemptId).winner, scores: operation.payload.scores }]
    : operation.type === 'winner-deadline' ? [{ type: 'WinnerConfirmed' }]
    : [{ type: operation.type, attemptId: operation.attemptId ?? null, actionId: operation.actionId ?? null }];
  return next;
}

export function observation(state, type, payload = {}, round = null) {
  return { matchId: state.id, version: state.version, type, payload,
    ...(round ? { attemptId: round.id, runId: round.runId } : {}),
    ...(type === 'confirm-bp' ? { actionId: state.action?.id } : {}) };
}
