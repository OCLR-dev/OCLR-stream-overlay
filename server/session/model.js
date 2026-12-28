import { randomUUID } from 'node:crypto';
import { parseBpRule, resolveActor, validBestOf, normalizeWsUrl } from './custom-rules.js';
import { followScene } from './presentation.js';
import { LDC_ROUND_BY_ID, LDC_S2_RULE, normalizeLdcS2Config } from './ldc-s2.js';
import {
  MAX_BAN_COUNT,
  banCountOf,
  allowSameModBanOf,
  fmEzMultiplierOf,
  exEnabledOf,
  exhibitionOf,
  fixedSeries,
  targetOf,
  seriesOf,
  drawnMapsOf,
  mapsPlayedOf,
  clampSeries,
  validSeries,
  isRaceToTarget,
  seriesComplete,
  canShowWinner,
  canShowDraw,
  exhibitionProgress,
  isTiebreakerScore,
  rulesOf,
  automaticResultEligible,
} from './rules.js';
import { migrateToV3 } from './records.js';

export {
  MAX_BAN_COUNT,
  banCountOf,
  allowSameModBanOf,
  fmEzMultiplierOf,
  exEnabledOf,
  targetOf,
  seriesOf,
  seriesComplete,
  canShowWinner,
  canShowDraw,
  exhibitionProgress,
  isTiebreakerScore,
  rulesOf,
  automaticResultEligible,
} from './rules.js';

export const SCENES = ['waiting', 'roll', 'mappool', 'playing', 'victory', 'pause'];
const BASE_MOD_ORDER = ['NM', 'HD', 'HR', 'DT', 'EZ', 'HT', 'FL', 'FM', 'CA'];
const MOD_PATTERN = /^(?:[A-Z][A-Z0-9]{1,5}|[1-9]\d?K)$/;
const SIDES = ['a', 'b'];

export const isValidMod = mod => typeof mod === 'string' && MOD_PATTERN.test(mod);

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
const isoAt = state => new Date(decidedAt(state)).toISOString();

export function newSession({ newId: makeId = randomUUID } = {}) {
  return {
    schema: 3,
    id: makeId(),
    version: 0,
    match: {
      title: 'OCLR S11',
      edition: null,
      fixtureId: null,
      poolId: null,
      provenance: 'manual',
      stage: 'group',
      mode: '4v4',
      source: '4x3',
      teams: {
        a: { id: null, name: '左队待设置', roster: [] },
        b: { id: null, name: '右队待设置', roster: [] },
      },
    },
    pool: [],
    series: { a: 0, b: 0 },
    bans: { a: [null, null], b: [null, null] },
    emptyBans: { a: [false, false], b: [false, false] },
    picks: {},
    activePick: null,
    mapResults: [],
    bpCursor: null,
    ex: { team: null, remaining: { a: 2, b: 2 } },
    ready: { a: false, b: false },
    roll: { a: null, b: null, winner: null, pickFirst: null, banFirst: null },
    warmup: false,
    scene: 'waiting',
    returnScene: null,
    paused: false,
    pauseType: 'normal',
    pauseTeam: null,
    pauseTimer: null,
    resumeAt: null,
    sceneOverride: null,
    winner: null,
    winnerConfirmed: false,
    winnerForced: false,
    skipNextAutoAward: false,
    auto: {
      bp: true,
      scenes: true,
      results: true,
      profile: 'unverified',
      left: '',
      right: '',
      mapDebounceMs: 400,
      rankingDebounceMs: 250,
    },
    history: [],
    undo: [],
    commandIds: [],
  };
}

export function newCustomSession(options = {}) {
  const s = newSession(options);
  Object.assign(s.match, {
    custom: true,
    bpPreset: null,
    title: '自定义赛事 · 待配置',
    stageName: '',
    bestOf: null,
    bpRule: '',
    exEnabled: false,
    fmEzMultiplier: 1,
    banCount: 2,
    allowSameModBan: true,
    logoMode: 'text',
    logoUpdatedAt: null,
    accentColor: '#d9483b',
    showStreamChat: false,
    showVictoryRecap: false,
  });
  s.auto.wsUrl = '';
  return s;
}

export const entryOf = (s, id) => (id ? s.pool.find(e => e.id === id) || null : null);

export function streamingImportNeedsInitialization(s) {
  return !(
    !s.match.fixtureId &&
    !s.pool.length &&
    !s.mapResults.length &&
    !Object.keys(s.picks).length &&
    !s.activePick &&
    !s.bpCursor &&
    s.scene === 'waiting' &&
    !s.paused &&
    !s.winnerConfirmed &&
    s.roll.a === null && s.roll.b === null && !s.roll.winner && !s.roll.pickFirst && !s.roll.banFirst &&
    SIDES.every(t => !s.bans[t].some(Boolean) && !s.emptyBans[t].some(Boolean) && s.series[t] === 0)
  );
}

const domain = s => Object.fromEntries(
  Object.entries(s).filter(([key]) => !['version', 'history', 'undo', 'commandIds'].includes(key)),
);

export function normalizePool(entries) {
  requireValue(Array.isArray(entries) && entries.length <= 120, '图池格式无效（最多 120 条）');
  const ids = new Set();
  return entries.map(entry => {
    requireValue(entry && text(entry.id, 100) && entry.id && !ids.has(entry.id), '图池条目 ID 必须唯一');
    ids.add(entry.id);
    requireValue(Number.isSafeInteger(entry.beatmapId) && entry.beatmapId > 0 && isValidMod(entry.mod), '谱面 ID 或 mod 无效');
    requireValue(text(entry.label, 24) && entry.label, '请填写图池标签，例如 HD2');
    for (const field of ['title', 'artist', 'difficulty']) requireValue(entry[field] == null || text(entry[field], 300), '谱面文字过长');
    return {
      id: entry.id,
      beatmapId: entry.beatmapId,
      mod: entry.mod,
      label: entry.label,
      title: entry.title || '',
      artist: entry.artist || '',
      difficulty: entry.difficulty || '',
      ...(Number.isSafeInteger(entry.setId) && entry.setId > 0 ? { setId: entry.setId } : {}),
    };
  });
}

function modSortRank(mod) {
  if (mod === 'TB') return 9999;
  const idx = BASE_MOD_ORDER.indexOf(mod);
  return idx >= 0 ? idx : 100;
}

function slotNumberOf(entry) {
  const suffix = entry.label.startsWith(entry.mod) ? entry.label.slice(entry.mod.length) : '';
  if (/^\d+$/.test(suffix)) return Number(suffix);
  const trailing = /(\d+)$/.exec(entry.label);
  return trailing ? Number(trailing[1]) : 0;
}

export function comparePoolSlots(a, b) {
  return modSortRank(a.mod) - modSortRank(b.mod) ||
    a.mod.localeCompare(b.mod) ||
    slotNumberOf(a) - slotNumberOf(b) ||
    a.label.localeCompare(b.label);
}

function normalizeRoster(roster) {
  requireValue(Array.isArray(roster) && roster.length <= 20, '名单格式无效');
  return roster.map(p => {
    requireValue(p && text(p.name, 80) && p.name.trim(), '选手姓名无效');
    requireValue(p.osuId == null || (Number.isSafeInteger(p.osuId) && p.osuId > 0), '选手 ID 无效');
    requireValue(p.tier == null || (Number.isInteger(p.tier) && p.tier >= 0 && p.tier <= 100), '选手 Tier 无效，请填写 0（队长）或 1–100 的整数，未知请留空');
    return {
      name: p.name.trim(),
      osuId: p.osuId ?? null,
      ...(p.tier == null ? {} : { tier: p.tier }),
    };
  });
}

function normalizeTeams(teams) {
  const result = {};
  for (const team of SIDES) {
    const value = teams?.[team];
    requireValue(value && text(value.name, 300) && value.name.trim(), '请填写双方队名');
    requireValue(value.id == null || text(value.id, 100), '队伍 ID 无效');
    requireValue(value.flagUpdatedAt === undefined || value.flagUpdatedAt === null || (typeof value.flagUpdatedAt === 'string' && value.flagUpdatedAt.length <= 64), '队旗标识无效');
    result[team] = {
      id: value.id || null,
      name: value.name.trim(),
      roster: normalizeRoster(value.roster),
      ...(value.flagUpdatedAt ? { flagUpdatedAt: value.flagUpdatedAt } : {}),
    };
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
  return {
    roundName: value.roundName.trim(),
    tiedMapPolicy,
    autoResults: value.autoResults,
    series: series === null ? null : series.type === 'first_to'
      ? { type: series.type, wins: series.wins }
      : { type: series.type, count: series.count, allowDraw: series.allowDraw },
  };
}

function normalizeBpAction(action, maxBanSlots = 2) {
  requireValue(action && ['ban', 'pick'].includes(action.kind) && side(action.team), '请明确 BP 动作与行动队伍');
  requireValue(action.kind !== 'ban' || (Number.isSafeInteger(action.slot) && action.slot >= 0 && action.slot < maxBanSlots), 'Ban 槽位无效');
  return {
    kind: action.kind,
    team: action.team,
    slot: action.kind === 'ban' ? action.slot : null,
    ...(Number.isSafeInteger(action.ordinal) && action.ordinal >= 1 ? { ordinal: action.ordinal } : {}),
  };
}

const bpStarted = s =>
  s.mapResults.length > 0 ||
  Object.keys(s.picks).length > 0 ||
  s.activePick !== null ||
  SIDES.some(t => s.bans[t].some(Boolean) || s.emptyBans[t].some(Boolean));

const simplePreset = s => s.match.bpPreset === 'single-ban-alternate';
const banDone = (s, team) => Boolean(s.bans[team][0] || s.emptyBans[team][0]);
const opposite = team => (team === 'a' ? 'b' : 'a');

function nextSimpleAction(s, exclude = null) {
  const cursor = s.bpCursor;
  if (!cursor) return null;
  const hasPickActivity = s.mapResults.length > 0 || Object.keys(s.picks).length > 0 || s.activePick !== null;
  const order = cursor.banFirst ? [cursor.banFirst, opposite(cursor.banFirst)] : SIDES;
  if (!hasPickActivity && !cursor.banFirst && !exclude && SIDES.every(t => !banDone(s, t))) return null;
  if (!hasPickActivity) {
    for (const team of order) {
      if (!banDone(s, team) && !(exclude?.kind === 'ban' && exclude.team === team)) {
        return { kind: 'ban', team, slot: 0 };
      }
    }
  }
  const team = cursor.repeatTeam || cursor.pickFirst || s.roll.pickFirst;
  if (!team) return null;
  cursor.repeatTeam = opposite(team);
  return { kind: 'pick', team, slot: null };
}

function syncSimpleFlow(s) {
  const lastPickTeam = s.activePick?.team
    ?? s.mapResults.at(-1)?.pickedBy
    ?? Object.values(s.picks).at(-1)?.team
    ?? null;
  const repeatTeam = lastPickTeam ? opposite(lastPickTeam) : (s.roll.pickFirst || null);
  s.bpCursor = {
    mode: 'rule',
    preset: 'single-ban-alternate',
    banFirst: s.roll.banFirst || null,
    pickFirst: s.roll.pickFirst || null,
    repeatTeam,
    current: null,
    queue: [],
    nextPair: 2,
  };
  if (s.activePick) {
    const next = nextSimpleAction(s);
    if (next) s.bpCursor.queue.push(next);
  } else if (!seriesComplete(s) && !isTiebreakerScore(s)) {
    s.bpCursor.current = takeNextBpAction(s);
  }
  return Boolean(s.bpCursor.current || s.bpCursor.queue.length);
}

function syncCustomFlow(s) {
  if (simplePreset(s)) {
    if (bpStarted(s)) return false;
    return syncSimpleFlow(s);
  }
  if (bpStarted(s) || s.bpCursor?.mode === 'manual') return false;
  const rule = parseBpRule(s.match.bpRule || '');
  const resolved = rule.map(row => ({ ...row, team: resolveActor(row.actor, s.roll) }));
  s.bpCursor = null;
  if (!rule.length || resolved.some(row => !row.team)) return false;
  const banCount = banCountOf(s);
  const counts = { a: 0, b: 0 };
  const queue = [];
  for (const row of resolved) {
    if (row.kind === 'alternate') continue;
    const slot = row.kind === 'ban' ? counts[row.team]++ : null;
    requireValue(
      slot === null || slot < banCount,
      banCount === 0
        ? '当前设置每队 0 个 Ban 槽，请先增加 Ban 数量或移除规则中的 ban'
        : `当前每队支持 ${banCount} 个 Ban 槽，请核对规则或调整每队 Ban 数量`,
    );
    queue.push(normalizeBpAction({ kind: row.kind, team: row.team, slot }, banCount));
  }
  const repeatTeam = resolved.find(row => row.kind === 'alternate')?.team || null;
  s.bpCursor = {
    mode: 'rule',
    banFirst: s.roll.banFirst,
    pickFirst: s.roll.pickFirst,
    repeatTeam,
    current: null,
    queue,
    nextPair: 2,
  };
  s.bpCursor.current = takeNextBpAction(s);
  return true;
}

function syncRollFlow(s) {
  if (s.match.custom) return syncCustomFlow(s);
  if (bpStarted(s) || s.bpCursor?.mode === 'manual') return false;
  if (!rulesOf(s).rollReady(s.roll)) {
    if (s.bpCursor?.mode === 'roll') s.bpCursor = null;
    return false;
  }
  const { banFirst, pickFirst } = s.roll;
  if (s.bpCursor?.mode === 'roll' && s.bpCursor.banFirst === banFirst && s.bpCursor.pickFirst === pickFirst) return true;
  const queue = rulesOf(s).opening({ banFirst, pickFirst }).map(item => normalizeBpAction(item, banCountOf(s)));
  const current = queue.shift() || null;
  s.bpCursor = { mode: 'roll', banFirst, pickFirst, current, queue, nextPair: 2 };
  return true;
}

export function takeNextBpAction(s) {
  const cursor = s.bpCursor;
  if (!cursor) return null;
  if (cursor.mode === 'rule' && cursor.preset === 'single-ban-alternate') {
    for (;;) {
      if (!cursor.queue.length) {
        const next = nextSimpleAction(s);
        if (next) cursor.queue.push(next);
      }
      const action = cursor.queue.shift() || null;
      if (!action) return null;
      if (action.kind === 'ban' && (s.bans[action.team][action.slot] || s.emptyBans[action.team][action.slot])) continue;
      return action;
    }
  }
  const replenish = () => {
    if (cursor.queue.length) return;
    if (cursor.mode === 'rule') {
      if (cursor.repeatTeam) {
        const team = cursor.repeatTeam;
        cursor.queue.push(normalizeBpAction({ kind: 'pick', team, slot: null }));
        cursor.repeatTeam = opposite(team);
      }
      return;
    }
    if (cursor.mode !== 'roll') return;
    const first = cursor.pickFirst || s.roll.pickFirst || 'a';
    cursor.queue.push(...rulesOf(s).replenish(first, cursor.nextPair).map(item => normalizeBpAction(item, banCountOf(s))));
    cursor.nextPair++;
  };
  for (;;) {
    replenish();
    const action = cursor.queue.shift() || null;
    if (!action) return null;
    if (action.kind === 'ban' && (s.bans[action.team][action.slot] || s.emptyBans[action.team][action.slot])) continue;
    return action;
  }
}

export function syncWinnerValidity(s) {
  if (!s.winnerConfirmed) {
    s.winnerForced = false;
    return;
  }
  if (s.winnerForced && side(s.winner)) {
    const opp = s.winner === 'a' ? 'b' : 'a';
    if (!canShowWinner(s, opp) && !canShowDraw(s)) return;
  }
  const valid = s.winner === null ? canShowDraw(s) : canShowWinner(s, s.winner);
  if (!valid) {
    s.winnerConfirmed = false;
    s.winnerForced = false;
    s.winner = null;
  }
}

function clearEntryMarks(s, entryId) {
  for (const team of SIDES) {
    for (let slot = 0; slot < s.bans[team].length; slot++) {
      if (s.bans[team][slot] === entryId) s.bans[team][slot] = null;
    }
  }
  delete s.picks[entryId];
  if (s.activePick?.entryId === entryId) s.activePick = null;
}

function advanceCursorIfPending(s, resultId = null) {
  if (!s.bpCursor || s.bpCursor.current || seriesComplete(s) || s.winnerConfirmed) return;
  if (s.match.custom && !targetOf(s)) return;
  if (isTiebreakerScore(s)) return;
  const nextAction = takeNextBpAction(s);
  s.bpCursor.current = nextAction;
  if (nextAction && resultId) s.bpCursor.advancedFromResultId = resultId;
  else delete s.bpCursor.advancedFromResultId;
}

function isPoolEntryAvailable(s, entryId) {
  if (SIDES.some(t => s.bans[t].includes(entryId))) return false;
  if (Object.hasOwn(s.picks, entryId)) return false;
  if (s.mapResults.some(r => r.entryId === entryId)) return false;
  return true;
}

function updatePool(s, entries) {
  const pool = normalizePool(entries);
  const used = new Set([
    ...Object.values(s.bans).flat().filter(Boolean),
    ...Object.keys(s.picks),
  ]);
  requireValue([...used].every(id => pool.some(e => e.id === id)), '不能删除已 Ban 或已 Pick 的谱面；请先清除对应图池标记');
  for (const slots of Object.values(s.bans)) {
    const mods = slots.filter(Boolean).map(id => pool.find(e => e.id === id).mod);
    requireValue(!mods.includes('TB'), 'TB 不可 Ban');
    if (!allowSameModBanOf(s)) {
      requireValue(['HD', 'HR', 'DT'].every(mod => mods.filter(m => m === mod).length <= 1), '该谱面改动会使现有 Ban 不符合限制，请先修正 Ban');
    }
  }
  if (s.activePick) {
    const after = pool.find(e => e.id === s.activePick.entryId);
    if (!after || after.mod === 'TB') {
      s.activePick = null;
      s.ex.team = null;
    }
  }
  s.pool = pool;
}

function normalizeFinalScore(finalScore) {
  if (finalScore == null) return null;
  requireValue(
    typeof finalScore === 'object' && !Array.isArray(finalScore) &&
    Number.isSafeInteger(finalScore.a) && finalScore.a >= 0 &&
    Number.isSafeInteger(finalScore.b) && finalScore.b >= 0,
    '单图最终队分格式无效',
  );
  return { a: finalScore.a, b: finalScore.b };
}

// Shared result recorder for both manual `record-map-result` and automatic `confirm-result`.
function applyMapResult(s, params) {
  const entry = params.entryId ? entryOf(s, params.entryId) : null;
  if (params.entryId) requireValue(entry, '该条目不在本场图池中');

  const drawAllowed = exhibitionOf(s)?.tiedMapPolicy === 'count_as_draw';
  const isDraw = params.winner === null && drawAllowed;
  requireValue(side(params.winner) || isDraw, '请指定本图胜方；仅当表演赛允许平局时可记平局');

  const entryId = entry?.id ?? null;
  const existingIndex = entryId ? s.mapResults.findIndex(r => r.entryId === entryId) : -1;
  const replaced = existingIndex >= 0 ? s.mapResults[existingIndex] : null;

  // Same-map replay overwrite fallback: rollback previous score and EX deduction first.
  if (replaced) {
    if (replaced.counted && side(replaced.winner)) {
      s.series[replaced.winner] = Math.max(0, s.series[replaced.winner] - 1);
    }
    if (side(replaced.exDeducted)) {
      s.ex.remaining[replaced.exDeducted] = Math.min(2, s.ex.remaining[replaced.exDeducted] + 1);
    }
  }

  const existingWasDraw = Boolean(replaced && replaced.winner === null);
  const baseDrawn = drawnMapsOf(s) - (existingWasDraw ? 1 : 0);
  const basePlayed = s.series.a + s.series.b + baseDrawn;

  const fixed = fixedSeries(s);
  if (isDraw && fixed) {
    requireValue(basePlayed + 1 <= fixed.count, '已完成图数已达到表演赛固定图数上限');
  }

  const mod = entry?.mod ?? (typeof params.mod === 'string' ? params.mod : null);
  const beatmapId = entry?.beatmapId ?? (Number.isSafeInteger(params.beatmapId) && params.beatmapId > 0 ? params.beatmapId : null);
  const label = entry?.label || (typeof params.label === 'string' && params.label) || (beatmapId ? `谱面 ${beatmapId}` : '');
  const title = entry?.title || (typeof params.title === 'string' ? params.title : '');

  let pickedBy = null;
  if (mod !== 'TB') {
    if (params.pickedBy !== undefined) {
      requireValue(params.pickedBy === null || side(params.pickedBy), '选图队伍无效');
      pickedBy = params.pickedBy;
    } else if (entryId) {
      pickedBy = s.picks[entryId]?.team ?? (s.activePick?.entryId === entryId ? s.activePick.team : null);
    }
  }

  let exTeam = null;
  if (rulesOf(s).ex && mod !== 'TB') {
    const requestedEx = params.exTeam !== undefined ? params.exTeam : s.ex.team;
    requireValue(requestedEx === null || side(requestedEx), 'EX 队伍无效');
    exTeam = requestedEx;
  }

  const finalScore = normalizeFinalScore(params.finalScore ?? null);

  // Increment series if not yet complete / below target (using projected state without replaced record).
  const target = targetOf(s);
  let counted = false;
  if (side(params.winner) && target !== null && target > 0) {
    const canCount = fixed
      ? basePlayed < fixed.count && s.series[params.winner] < target
      : !seriesComplete(s) && s.series[params.winner] < target;
    if (canCount) {
      s.series[params.winner] += 1;
      counted = true;
    }
  }

  // Auto-deduct EX if active and remaining > 0.
  let exDeducted = null;
  if (side(exTeam) && s.ex.remaining[exTeam] > 0) {
    s.ex.remaining[exTeam] -= 1;
    exDeducted = exTeam;
  }

  const record = {
    id: newId(s),
    entryId,
    beatmapId,
    mod,
    label,
    title,
    pickedBy,
    winner: params.winner,
    exTeam,
    finalScore,
    ...(params.scoreCalculation ? { scoreCalculation: clone(params.scoreCalculation) } : {}),
    source: params.source === 'tosu' ? 'tosu' : 'manual',
    counted,
    exDeducted,
    at: isoAt(s),
  };

  if (existingIndex >= 0) {
    s.mapResults[existingIndex] = record;
    if (s.bpCursor?.advancedFromResultId === replaced.id) {
      s.bpCursor.advancedFromResultId = record.id;
    }
  } else {
    s.mapResults.push(record);
  }

  if (s.activePick && (!entryId || s.activePick.entryId === entryId)) {
    s.activePick = null;
  }

  syncWinnerValidity(s);
  return record;
}

function applyCommand(s, command) {
  const p = command.payload || {};
  switch (command.type) {
    case 'set-series': {
      const old = seriesOf(s);
      let next;
      if (p.team !== undefined || p.delta !== undefined) {
        requireValue(side(p.team) && Number.isSafeInteger(p.delta), '请提供有效的队伍与分数变化');
        next = clampSeries(s, { ...old, [p.team]: old[p.team] + p.delta }, p.team);
      } else {
        requireValue(Number.isSafeInteger(p.a) && Number.isSafeInteger(p.b), '系列比分必须为整数');
        const changedSide = p.a !== old.a && p.b === old.b ? 'a' : p.b !== old.b && p.a === old.a ? 'b' : null;
        next = clampSeries(s, { a: p.a, b: p.b }, changedSide);
      }
      s.series = next;
      syncWinnerValidity(s);
      return `更新系列比分 ${old.a}:${old.b} → ${next.a}:${next.b}`;
    }

    case 'record-map-result': {
      const record = applyMapResult(s, { ...p, source: 'manual' });
      advanceCursorIfPending(s, record.id);
      const outcome = record.winner === null ? '平局' : `${s.match.teams[record.winner].name} 胜`;
      return `已记录 ${record.label || '本图'}：${outcome}（系列比分 ${s.series.a}:${s.series.b}）`;
    }

    case 'update-map-result': {
      const record = s.mapResults.find(r => r.id === p.id);
      requireValue(record, '找不到对应的单图战报');
      let edited = false;
      if (p.winner !== undefined) {
        const drawAllowed = exhibitionOf(s)?.tiedMapPolicy === 'count_as_draw';
        const isDraw = p.winner === null && drawAllowed;
        requireValue(side(p.winner) || isDraw, '胜方无效');
        const oldWinner = record.winner;
        if (p.winner !== oldWinner) {
          const target = targetOf(s);
          const fixed = fixedSeries(s);
          const race = isRaceToTarget(s);
          const nextSeries = { ...s.series };
          if (record.counted && side(oldWinner)) {
            nextSeries[oldWinner] = Math.max(0, nextSeries[oldWinner] - 1);
          }
          const otherDrawn = drawnMapsOf(s) - (oldWinner === null ? 1 : 0);

          if (p.winner === null) {
            if (fixed) {
              requireValue(nextSeries.a + nextSeries.b + otherDrawn + 1 <= fixed.count, '已完成图数已达到表演赛固定图数上限');
            }
            s.series = nextSeries;
            record.winner = null;
            record.counted = false;
          } else {
            let nextCounted = false;
            if (target !== null && target > 0 && (record.counted || oldWinner === null)) {
              const opp = p.winner === 'a' ? 'b' : 'a';
              const withinLimit = fixed
                ? nextSeries.a + nextSeries.b + otherDrawn < fixed.count && nextSeries[p.winner] < target
                : nextSeries[p.winner] < target && !(race && nextSeries[opp] >= target);
              if (withinLimit) {
                nextSeries[p.winner] += 1;
                nextCounted = true;
              }
            }
            s.series = nextSeries;
            record.winner = p.winner;
            record.counted = nextCounted;
          }
          edited = true;
          syncWinnerValidity(s);
        }
      }
      if (p.pickedBy !== undefined) {
        requireValue(p.pickedBy === null || side(p.pickedBy), '选图队伍无效');
        record.pickedBy = p.pickedBy;
        edited = true;
      }
      if (p.finalScore !== undefined) {
        record.finalScore = normalizeFinalScore(p.finalScore);
        edited = true;
      }
      if (p.exTeam !== undefined) {
        requireValue(p.exTeam === null || side(p.exTeam), 'EX 队伍无效');
        record.exTeam = p.exTeam;
        edited = true;
      }
      if (edited) record.source = 'manual';
      return `已更新 ${record.label || '本图'} 战报`;
    }

    case 'delete-map-result': {
      const index = s.mapResults.findIndex(r => r.id === p.id);
      requireValue(index >= 0, '找不到对应的单图战报');
      const [removed] = s.mapResults.splice(index, 1);
      if (removed.counted && side(removed.winner)) {
        s.series[removed.winner] = Math.max(0, s.series[removed.winner] - 1);
      }
      if (side(removed.exDeducted)) {
        s.ex.remaining[removed.exDeducted] = Math.min(2, s.ex.remaining[removed.exDeducted] + 1);
      }
      syncWinnerValidity(s);
      return `已删除 ${removed.label || '单图'} 战报`;
    }

    case 'replay-last-map': {
      requireValue(s.mapResults.length > 0, '当前没有可重赛的战报记录');
      const last = s.mapResults.pop();
      if (last.counted && side(last.winner)) {
        s.series[last.winner] = Math.max(0, s.series[last.winner] - 1);
      }
      if (side(last.exDeducted)) {
        s.ex.remaining[last.exDeducted] = Math.min(2, s.ex.remaining[last.exDeducted] + 1);
      }
      s.ex.team = rulesOf(s).ex && last.mod !== 'TB' && side(last.exTeam) ? last.exTeam : null;
      const entry = last.entryId ? entryOf(s, last.entryId) : null;
      if (entry && entry.mod !== 'TB' && side(last.pickedBy)) {
        s.picks[entry.id] ??= { team: last.pickedBy, at: last.at, source: 'manual' };
        s.activePick = { entryId: entry.id, team: last.pickedBy, at: isoAt(s), started: false };
      } else {
        s.activePick = null;
      }
      if (s.bpCursor && s.bpCursor.current && s.bpCursor.advancedFromResultId === last.id) {
        s.bpCursor.queue.unshift(s.bpCursor.current);
        s.bpCursor.current = null;
        delete s.bpCursor.advancedFromResultId;
      }
      s.skipNextAutoAward = false;
      syncWinnerValidity(s);
      return `已撤回并准备重赛 ${last.label || '上一局'}`;
    }

    case 'apply-pool-action': {
      const entry = entryOf(s, p.entryId);
      requireValue(entry, '该条目不在本场图池中');
      requireValue(['ban', 'pick', 'clear'].includes(p.action), '图池操作无效');

      if (p.action === 'clear') {
        clearEntryMarks(s, entry.id);
        return `已清除 ${entry.label} 的图池标记`;
      }

      if (p.action === 'ban') {
        const banCount = banCountOf(s);
        requireValue(banCount > 0, '本场已设为 0 Ban；如需 Ban 图请在「比赛配置 → 本场资料」调整每队 Ban 数量');
        requireValue(entry.mod !== 'TB', 'TB 不可 Ban');
        requireValue(side(p.team), '请选择 Ban 队伍');
        const allSlots = Array.from({ length: banCount }, (_, i) => i);
        let slot;
        if (p.slot !== undefined) {
          requireValue(Number.isSafeInteger(p.slot) && p.slot >= 0 && p.slot < banCount, 'Ban 槽位无效');
          slot = p.slot;
        } else {
          const existingOwn = s.bans[p.team].indexOf(entry.id);
          slot = existingOwn >= 0
            ? existingOwn
            : allSlots.find(i => !s.bans[p.team][i] && !s.emptyBans[p.team][i]);
          if (slot === undefined) slot = allSlots.find(i => !s.bans[p.team][i]);
          requireValue(slot !== undefined, `该队 ${banCount} 个 Ban 槽已满，请指定槽位或先清除`);
        }
        if (!allowSameModBanOf(s)) {
          requireValue(
            !['HD', 'HR', 'DT'].includes(entry.mod) ||
            !s.bans[p.team].some((id, idx) => idx !== slot && id !== entry.id && entryOf(s, id)?.mod === entry.mod),
            '同队不能重复 Ban 此 mod（NM/FM 例外）',
          );
        }
        clearEntryMarks(s, entry.id);
        s.bans[p.team][slot] = entry.id;
        s.emptyBans[p.team][slot] = false;
        if (s.bpCursor?.current?.kind === 'ban' &&
            (s.bans[s.bpCursor.current.team][s.bpCursor.current.slot] || s.emptyBans[s.bpCursor.current.team][s.bpCursor.current.slot])) {
          s.bpCursor.current = takeNextBpAction(s);
          delete s.bpCursor.advancedFromResultId;
        }
        return `${s.match.teams[p.team].name} Ban ${slot + 1} ${entry.label}`;
      }

      // action === 'pick'
      requireValue(entry.mod !== 'TB', 'TB 无需标记普通 Pick');
      requireValue(side(p.team), '请选择 Pick 队伍');
      clearEntryMarks(s, entry.id);
      const at = isoAt(s);
      s.picks[entry.id] = { team: p.team, at, source: 'manual' };
      s.activePick = { entryId: entry.id, team: p.team, at, started: false };
      if (s.bpCursor) {
        if (s.bpCursor.current?.kind === 'pick') {
          if (s.bpCursor.current.team === p.team) {
            s.bpCursor.current = null;
            delete s.bpCursor.advancedFromResultId;
          } else if (s.bpCursor.mode === 'rule' && (s.bpCursor.preset === 'single-ban-alternate' || (!s.bpCursor.queue.length && s.bpCursor.repeatTeam))) {
            s.bpCursor.repeatTeam = opposite(p.team);
            s.bpCursor.current = null;
            s.bpCursor.queue = [];
            delete s.bpCursor.advancedFromResultId;
          } else {
            const matchIdx = s.bpCursor.queue.findIndex(item => item.kind === 'pick' && item.team === p.team);
            if (matchIdx >= 0) {
              s.bpCursor.queue.splice(matchIdx, 1);
              s.bpCursor.queue.unshift(s.bpCursor.current);
              s.bpCursor.current = null;
              delete s.bpCursor.advancedFromResultId;
            }
          }
        } else if (!s.bpCursor.current) {
          if (s.bpCursor.queue.length > 0 && s.bpCursor.queue[0].kind === 'pick' && s.bpCursor.queue[0].team === p.team) {
            s.bpCursor.queue.shift();
            delete s.bpCursor.advancedFromResultId;
          } else if (s.bpCursor.mode === 'rule' && !s.bpCursor.queue.length && s.bpCursor.repeatTeam) {
            s.bpCursor.repeatTeam = opposite(p.team);
            delete s.bpCursor.advancedFromResultId;
          }
        }
      }
      return `${s.match.teams[p.team].name} Pick ${entry.label}`;
    }

    case 'set-ban-slot': {
      const banCount = banCountOf(s);
      requireValue(banCount > 0, '本场已设为 0 Ban');
      requireValue(side(p.team) && Number.isSafeInteger(p.slot) && p.slot >= 0 && p.slot < banCount, '请选择有效的队伍及 Ban 槽位');
      const empty = p.empty === true;
      requireValue(p.entryId === null || typeof p.entryId === 'string', 'Ban 谱面参数无效');
      requireValue(!empty || p.entryId === null, '空 Ban 不能同时指定谱面');
      let entry = null;
      if (p.entryId !== null) {
        entry = entryOf(s, p.entryId);
        requireValue(entry && entry.mod !== 'TB', '请选择本场图池中的普通谱面，TB 不可 Ban');
        if (!allowSameModBanOf(s)) {
          requireValue(
            !['HD', 'HR', 'DT'].includes(entry.mod) ||
            !s.bans[p.team].some((id, idx) => idx !== p.slot && id !== entry.id && entryOf(s, id)?.mod === entry.mod),
            '同队不能重复 Ban 此 mod（NM/FM 例外）',
          );
        }
        clearEntryMarks(s, entry.id);
      }
      s.bans[p.team][p.slot] = entry ? entry.id : null;
      s.emptyBans[p.team][p.slot] = empty;
      if (s.bpCursor?.current?.kind === 'ban' && s.bpCursor.current.team === p.team && s.bpCursor.current.slot === p.slot && (entry || empty)) {
        s.bpCursor.current = takeNextBpAction(s);
        delete s.bpCursor.advancedFromResultId;
      }
      return `已设置 ${s.match.teams[p.team].name} Ban ${p.slot + 1}：${entry?.label || (empty ? '空 Ban' : '清空')}`;
    }

    case 'skip-ban': {
      const banCount = banCountOf(s);
      const team = p.team ?? (s.bpCursor?.current?.kind === 'ban' ? s.bpCursor.current.team : null);
      const slot = p.slot ?? (s.bpCursor?.current?.kind === 'ban' ? s.bpCursor.current.slot : null);
      requireValue(side(team) && Number.isSafeInteger(slot) && slot >= 0 && slot < banCount, '请指定空 Ban 的队伍与槽位');
      s.bans[team][slot] = null;
      s.emptyBans[team][slot] = true;
      if (s.bpCursor?.current?.kind === 'ban' && s.bpCursor.current.team === team && s.bpCursor.current.slot === slot) {
        s.bpCursor.current = takeNextBpAction(s);
        delete s.bpCursor.advancedFromResultId;
      }
      const suffix = text(p.reason) && p.reason.trim() ? `：${p.reason.trim()}` : '';
      return `${s.match.teams[team].name} 空 Ban（槽 ${slot + 1}）${suffix}`;
    }

    case 'set-bp-preset': {
      requireValue(s.match.custom && [null, 'single-ban-alternate'].includes(p.value), '请选择有效 BP 流程');
      requireValue(!s.paused, '请先结束暂停，再接续 BP 流程');
      if (p.value && simplePreset(s) && s.bpCursor?.preset === p.value) {
        return '当前已采用双方各一次 Ban，随后自动交替 Pick；保留当前动作与进度';
      }
      if (p.value) {
        requireValue(banCountOf(s) >= 1, '单轮 Ban 预设至少需要每队 1 个 Ban 槽，请先调整 Ban 数量');
        requireValue(!SIDES.some(t => s.bans[t].slice(1).some(Boolean) || s.emptyBans[t].slice(1).some(Boolean)), '已有第二轮及以上 Ban，请先核对或撤销后再采用单轮 Ban 流程');
        s.match.bpPreset = p.value;
        s.match.bpRule = '';
        syncSimpleFlow(s);
      } else {
        requireValue(!bpStarted(s), 'BP 已开始；请直接调整 BP 动作，保留已发生记录');
        s.match.bpPreset = null;
        s.bpCursor = null;
      }
      return p.value
        ? '已接续双方各一次 Ban，随后自动交替 Pick；保留已有 Ban、选图、赛果与当前局，未观察到的开场不补造'
        : '等待明确 BP 规则或下一动作';
    }

    case 'set-bp-rule': {
      requireValue(s.match.custom, '此入口只用于自定义赛事');
      parseBpRule(p.value);
      requireValue(!bpStarted(s) || p.value.trim() === s.match.bpRule, 'BP 已开始；请直接调整图池或撤销到开始前再修改规则');
      requireValue(!s.match.bpPreset || !bpStarted(s), '当前使用单轮 Ban 流程；已开始时请直接调整图池动作');
      s.match.bpPreset = null;
      s.match.bpRule = p.value.trim();
      syncCustomFlow(s);
      return '已同步自定义 BP 规则；资料不足时等待，绝不套用 OCLR 顺序';
    }

    case 'set-bp-cursor': {
      if (p === null || p.clear === true) {
        s.bpCursor = null;
        return '已清空 BP 顺位游标';
      }
      const mode = p.mode === 'roll' ? 'roll' : p.mode === 'rule' ? 'rule' : 'manual';
      const banCount = banCountOf(s);
      let queue;
      if (p.queue !== undefined) {
        requireValue(Array.isArray(p.queue) && p.queue.length <= 40, 'BP 序列过长');
        queue = p.queue.map(item => normalizeBpAction(item, banCount));
      } else {
        queue = s.bpCursor?.queue ? clone(s.bpCursor.queue) : [];
      }
      let current;
      if (p.current !== undefined) {
        current = p.current === null ? null : normalizeBpAction(p.current, banCount);
      } else {
        current = s.bpCursor?.current ? clone(s.bpCursor.current) : null;
      }
      const banFirst = p.banFirst !== undefined ? (p.banFirst === null ? null : (requireValue(side(p.banFirst), '先 Ban 队伍无效'), p.banFirst)) : (s.bpCursor?.banFirst ?? s.roll.banFirst ?? null);
      const pickFirst = p.pickFirst !== undefined ? (p.pickFirst === null ? null : (requireValue(side(p.pickFirst), '先 Pick 队伍无效'), p.pickFirst)) : (s.bpCursor?.pickFirst ?? s.roll.pickFirst ?? null);
      const nextPair = p.nextPair !== undefined
        ? (requireValue(Number.isSafeInteger(p.nextPair) && p.nextPair >= 1, 'BP 轮次无效'), p.nextPair)
        : (s.bpCursor?.nextPair ?? 2);
      const repeatTeam = p.repeatTeam !== undefined ? (p.repeatTeam === null ? null : (requireValue(side(p.repeatTeam), '轮换队伍无效'), p.repeatTeam)) : (s.bpCursor?.repeatTeam ?? null);
      s.bpCursor = {
        mode,
        banFirst,
        pickFirst,
        current,
        queue,
        nextPair,
        ...(repeatTeam ? { repeatTeam } : {}),
        ...(p.preset ? { preset: p.preset } : s.bpCursor?.preset ? { preset: s.bpCursor.preset } : {}),
      };
      return '已更新 BP 顺位游标';
    }

    case 'set-ex': {
      requireValue(rulesOf(s).ex, s.match.custom ? '本场未启用 EX 规则；如需使用请在「比赛配置 → 本场资料」开启' : '表演赛不使用 S11 EX 规则');
      const nextTeam = p.team !== undefined ? p.team : s.ex.team;
      requireValue(nextTeam === null || side(nextTeam), 'EX 开启方无效');
      let nextRemaining = { ...s.ex.remaining };
      if (p.remaining !== undefined) {
        requireValue(SIDES.every(t => [0, 1, 2].includes(p.remaining?.[t])), 'EX 剩余次数无效');
        nextRemaining = { a: p.remaining.a, b: p.remaining.b };
      }
      if (nextTeam !== null && s.activePick && entryOf(s, s.activePick.entryId)?.mod === 'TB') {
        throw new SessionRejection('TB 禁 EX');
      }
      s.ex = { team: nextTeam, remaining: nextRemaining };
      return `EX 剩余次数：${s.match.teams.a.name} ${nextRemaining.a}，${s.match.teams.b.name} ${nextRemaining.b}；${nextTeam ? `${s.match.teams[nextTeam].name} 本图已开启` : '本图未开启'}`;
    }

    case 'set-skip-auto-award': {
      const skip = typeof p.skip === 'boolean' ? p.skip : p.enabled;
      requireValue(typeof skip === 'boolean', '跳过自动计胜开关无效');
      s.skipNextAutoAward = skip;
      return skip ? '已设置跳过本局自动计胜' : '已恢复本局自动计胜';
    }

    case 'display': {
      const scene = p.scene === 'map-result' ? 'playing' : p.scene;
      requireValue(SCENES.includes(scene) && scene !== 'pause', '显示画面无效');
      s.scene = scene;
      s.sceneOverride = { scene, until: 'next-match-event' };
      return '手动覆盖播出画面，下一有效比赛事件自动接回；数据跟随继续';
    }

    case 'pause': {
      const kind = p.kind === undefined ? 'normal' : p.kind;
      requireValue(['normal', 'technical', 'tactical'].includes(kind), '暂停类型无效');
      const pauseTeam = kind === 'tactical' ? (p.team ?? null) : null;
      requireValue(pauseTeam === null || side(pauseTeam), '战术暂停队伍无效');
      if (!s.paused) {
        s.returnScene = s.scene;
        s.pauseTimer = null;
        s.resumeAt = null;
      }
      s.paused = true;
      s.scene = 'pause';
      s.pauseType = kind;
      s.pauseTeam = pauseTeam;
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
      s.scene = s.returnScene;
      s.returnScene = null;
      s.paused = false;
      s.pauseTeam = null;
      s.sceneOverride = null;
      s.pauseTimer = null;
      s.resumeAt = null;
      return '恢复暂停前画面';

    case 'warmup':
      requireValue(typeof p.enabled === 'boolean', 'Warm-up 开关无效');
      s.warmup = p.enabled;
      return p.enabled ? '热身显示已开启' : '热身显示已关闭';

    case 'winner': {
      const force = p.force === true;
      const draw = p.team === null && canShowDraw(s);
      if (force) {
        requireValue(side(p.team) || draw, '强制指定胜方需选择红队或蓝队');
      } else {
        requireValue(draw || canShowWinner(s, p.team), exhibitionOf(s) ? '赛制结束条件或胜方尚未确认' : '该队尚未达到系列目标');
      }
      s.winner = p.team;
      s.winnerConfirmed = true;
      s.winnerForced = Boolean(force && side(p.team) && !canShowWinner(s, p.team));
      s.scene = 'victory';
      s.sceneOverride = null;
      if (draw) return '展示人工核对的表演赛平局';
      return force ? `强制指定胜方：${s.match.teams[p.team].name}` : '展示人工核对的 Winner';
    }

    case 'ready':
      requireValue(side(p.team), '就绪队伍无效');
      requireValue(typeof p.ready === 'boolean', '就绪状态无效');
      s.ready[p.team] = p.ready;
      return '更新就绪';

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
      return built ? '已同步 Roll，按独立先 Ban / 先 Pick 自动建立 BP 顺位游标' : '已同步 Roll 点数与先手，保留当前进度与比分';
    }

    case 'set-ldc-s2': {
      requireValue(s.match.custom, 'LDC S2 V3.1 模式仅适用于自定义赛事');
      let nextLdc;
      try {
        nextLdc = normalizeLdcS2Config(p, s.match.ldcS2);
      } catch (error) {
        throw new SessionRejection(error instanceof Error ? error.message : 'LDC S2 配置无效');
      }
      s.match.ldcS2 = nextLdc;
      if (nextLdc.enabled) s.ex.team = null;
      const roundMeta = LDC_ROUND_BY_ID[nextLdc.round];
      if (p.dataset !== undefined) {
        const count = nextLdc.dataset?.players?.length ?? 0;
        const modeText = nextLdc.dataset?.precisionMode === 'official-exact' ? '正式完整精度' : '公示预估';
        return count > 0
          ? `已导入 LDC S2 参数（${count} 人 · ${modeText}）`
          : '已清空 LDC S2 参数表';
      }
      if (p.bindings !== undefined) {
        const confirmed = nextLdc.bindings.filter(b => b.confirmed).length;
        return `已更新 LDC S2 UID 绑定（已确认 ${confirmed} / ${nextLdc.bindings.length}）`;
      }
      if (p.mask !== undefined) {
        const alignLabel = nextLdc.mask.align === 'top-right' ? '右上角' : '顶部居中';
        return `已更新 LDC S2 遮罩（${alignLabel} · ${nextLdc.mask.width}×${nextLdc.mask.height} · 不透明度 ${nextLdc.mask.opacity}%，偏移 ${nextLdc.mask.offsetX},${nextLdc.mask.offsetY}）`;
      }
      if (p.allowEstimateAutoAward !== undefined && p.enabled === undefined) {
        return nextLdc.allowEstimateAutoAward
          ? '已开启 LDC S2 估算自动判胜（分差 ≥ 1,000 分生效）'
          : '已关闭 LDC S2 估算自动判胜（恢复手动记胜）';
      }
      if (p.round !== undefined && p.enabled === undefined) {
        return `已切换 LDC S2 轮次：${roundMeta.label}（${roundMeta.star}★）`;
      }
      return nextLdc.enabled
        ? `已开启 LDC S2 V3.1 模式（${roundMeta.label} · ${roundMeta.star}★）`
        : '已关闭 LDC S2 V3.1 模式，恢复原有计分';
    }

    case 'setting': {
      const { field, value } = p;
      if (field === 'stageName') {
        requireValue(s.match.custom && text(value, 80), '阶段名称最多 80 字');
        s.match.stageName = value.trim();
      } else if (field === 'bestOf') {
        requireValue(s.match.custom && (value === null || validBestOf(value)), 'BO 须为 1 到 31 的奇数；不明确时留空');
        requireValue(value !== null || (s.mapResults.length === 0 && SIDES.every(t => s.series[t] === 0)), '已有局次或比分，不能清空 BO；可修改明确的奇数 BO');
        s.match.bestOf = value;
        const nextTarget = targetOf(s);
        requireValue(!nextTarget || SIDES.every(t => s.series[t] <= nextTarget), '现有系列比分超出新 BO 目标，请先校正比分');
        syncWinnerValidity(s);
      } else if (field === 'title') {
        requireValue(text(value), '比赛标题最多 160 字');
        s.match.title = value;
      } else if (field === 'mode') {
        const exhibition = exhibitionOf(s);
        requireValue((s.match.custom || exhibition ? ['1v1', '2v2', '3v3', '4v4'] : ['3v3', '4v4']).includes(value), '常规人数无效');
        if (exhibition && s.match.mode !== value) exhibition.autoResults = false;
        s.match.mode = value;
        if (s.match.custom && value === '1v1') {
          s.match.exEnabled = false;
          s.ex.team = null;
        }
      } else if (field === 'exEnabled') {
        requireValue(s.match.custom && typeof value === 'boolean', 'EX 规则开关仅用于自定义赛事');
        requireValue(!value || Number.parseInt(s.match.mode, 10) >= 2, '1v1 赛制无法开启减员 EX 规则');
        s.match.exEnabled = value;
        if (!value) s.ex.team = null;
      } else if (field === 'fmEzMultiplier') {
        requireValue(s.match.custom && typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 3, 'FM EZ 倍率须为 1 到 3 之间的数字');
        s.match.fmEzMultiplier = Math.round(value * 100) / 100;
      } else if (field === 'banCount') {
        requireValue(s.match.custom && Number.isSafeInteger(value) && value >= 0 && value <= MAX_BAN_COUNT, `每队 Ban 数量须为 0 到 ${MAX_BAN_COUNT} 的整数`);
        const currentCount = banCountOf(s);
        if (value < currentCount) {
          const hasOverflow = SIDES.some(t => s.bans[t].slice(value).some(Boolean) || s.emptyBans[t].slice(value).some(Boolean));
          requireValue(!hasOverflow, '超出新上限的 Ban 槽已有记录，请先清除对应 Ban 后再减少数量');
          if (s.bpCursor?.current?.kind === 'ban' && s.bpCursor.current.slot >= value) {
            throw new SessionRejection('当前 BP 顺位包含超出新上限的 Ban，请先调整 BP 规则或游标');
          }
          if (s.bpCursor?.queue?.some(item => item.kind === 'ban' && item.slot >= value)) {
            throw new SessionRejection('待执行 BP 队列包含超出新上限的 Ban，请先调整 BP 规则或游标');
          }
        }
        if (value === 0 && s.match.bpPreset === 'single-ban-alternate') {
          throw new SessionRejection('单轮 Ban 预设至少需要 1 个 Ban 槽，请先取消预设');
        }
        if (s.match.bpRule) {
          const parsed = parseBpRule(s.match.bpRule);
          const counts = { a: 0, b: 0 };
          for (const row of parsed) {
            if (row.kind !== 'ban') continue;
            const team = resolveActor(row.actor, s.roll) || (row.actor.includes('other') ? 'b' : 'a');
            counts[team]++;
            requireValue(counts[team] <= value, `当前文字 BP 规则需要超过 ${value} 个 Ban 槽，请先修改规则`);
          }
        }
        s.match.banCount = value;
        for (const team of SIDES) {
          s.bans[team] = Array.from({ length: value }, (_, i) => s.bans[team][i] ?? null);
          s.emptyBans[team] = Array.from({ length: value }, (_, i) => Boolean(s.emptyBans[team][i]));
        }
        if (!bpStarted(s) && s.bpCursor?.mode !== 'manual') syncCustomFlow(s);
      } else if (field === 'allowSameModBan') {
        requireValue(s.match.custom && typeof value === 'boolean', '同 Mod Ban 限制开关无效');
        if (!value) {
          for (const slots of Object.values(s.bans)) {
            const mods = slots.filter(Boolean).map(id => entryOf(s, id)?.mod).filter(Boolean);
            requireValue(['HD', 'HR', 'DT'].every(mod => mods.filter(m => m === mod).length <= 1), '已有同队重复 Ban 同一 HD/HR/DT，请先修正 Ban 后再开启限制');
          }
        }
        s.match.allowSameModBan = value;
      } else if (field === 'logoMode') {
        requireValue(s.match.custom && ['text', 'image', 'hidden'].includes(value), '赛事 Logo 显示方式无效');
        s.match.logoMode = value;
      } else if (field === 'logoUpdatedAt') {
        requireValue(s.match.custom && (value === null || (typeof value === 'string' && value.length <= 64)), '赛事 Logo 标识无效');
        s.match.logoUpdatedAt = value;
        if (value && s.match.logoMode !== 'hidden') s.match.logoMode = 'image';
        if (!value && s.match.logoMode === 'image') s.match.logoMode = 'text';
      } else if (field === 'accentColor') {
        requireValue(s.match.custom && (value === '' || value === null || (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value))), '主题强调色须为 6 位 Hex 色值（如 #d9483b）');
        s.match.accentColor = value ? value.toLowerCase() : '#d9483b';
      } else if (field === 'showStreamChat') {
        requireValue(s.match.custom && typeof value === 'boolean', '直播间弹幕窗开关无效');
        s.match.showStreamChat = value;
      } else if (field === 'showVictoryRecap') {
        requireValue(s.match.custom && typeof value === 'boolean', '赛后逐图战报开关无效');
        s.match.showVictoryRecap = value;
      } else if (field === 'source') {
        requireValue(['4x3', '16x9'].includes(value), '游戏源比例无效');
        s.match.source = value;
      } else if (field === 'team-name' || field === 'roster') {
        requireValue(side(p.team), '请选择对应队伍');
        const teams = clone(s.match.teams);
        if (field === 'team-name') teams[p.team].name = value;
        else teams[p.team].roster = value;
        s.match.teams = normalizeTeams(teams);
        s.match.provenance = 'manual';
      } else if (field === 'team-flag') {
        requireValue(s.match.custom && side(p.team), '队伍旗帜仅用于自定义赛事');
        requireValue(value === null || (typeof value === 'string' && value.length <= 64), '队伍旗帜标识无效');
        const teams = clone(s.match.teams);
        if (value) teams[p.team].flagUpdatedAt = value;
        else delete teams[p.team].flagUpdatedAt;
        s.match.teams = normalizeTeams(teams);
      } else if (field === 'pool') {
        updatePool(s, value);
        s.match.provenance = 'manual';
      } else {
        throw new Error('设置字段无效');
      }
      return `已同步${{
        stageName: '阶段名称', bestOf: 'BO', title: '比赛标题', mode: '常规人数', source: '游戏源比例',
        exEnabled: 'EX 规则开关', fmEzMultiplier: 'FM EZ 倍率', banCount: '每队 Ban 数量',
        allowSameModBan: '同 Mod Ban 规则', logoMode: '赛事 Logo 显示方式', logoUpdatedAt: '赛事 Logo',
        accentColor: '主题强调色', showStreamChat: '直播间弹幕窗显示', showVictoryRecap: '赛后逐图战报显示',
        'team-name': '队名', roster: '队伍名单', 'team-flag': '队伍旗帜', pool: '本场图池',
      }[field]}，保留比赛进度与记录`;
    }

    case 'set-stage': {
      requireValue(!s.match.custom, '阶段无效：自定义赛事请设置阶段名称和 BO');
      requireValue(!exhibitionOf(s), '请先初始化表演赛，再设置正式比赛阶段');
      requireValue(['group', 'elimination', 'final'].includes(p.stage), '比赛阶段无效');
      s.match.stage = p.stage;
      requireValue(SIDES.every(t => s.series[t] <= targetOf(s)), '现有系列比分超出该阶段目标，请先校正比分');
      syncWinnerValidity(s);
      return `更新比赛阶段：${{ group: '小组赛 · BO11', elimination: '淘汰赛 · BO11', final: '决赛 · BO13' }[p.stage]}`;
    }

    case 'auto': {
      requireValue(typeof p.bp === 'boolean' && typeof p.scenes === 'boolean', '自动跟随开关无效');
      requireValue(p.results === undefined || typeof p.results === 'boolean', '自动计胜开关无效');
      if (p.profile !== undefined) {
        requireValue(['unverified', 'stable-tourney'].includes(p.profile) && text(p.left, 80) && text(p.right, 80), '房间资料格式无效');
        Object.assign(s.auto, { profile: p.profile, left: p.left, right: p.right });
      }
      let wsUrl = s.auto.wsUrl;
      if (s.match.custom && p.wsUrl !== undefined) {
        wsUrl = p.wsUrl === null ? null : normalizeWsUrl(p.wsUrl);
      }
      s.auto = {
        ...s.auto,
        ...(s.match.custom ? { wsUrl } : {}),
        bp: p.bp,
        scenes: p.scenes,
        results: p.results ?? s.auto.results,
      };
      requireValue(p.locked !== true, '已移除全局人工接管；人工修正直接生效，需要停住自动流程时请明确暂停');
      return '更新自动跟随设置；房间左右队名直接读取 tosu';
    }

    case 'import-streaming': {
      requireValue(!s.match.custom, '自定义赛事不接入 OCLR 直播任务');
      requireValue(p.confirmedMatchId === undefined || p.confirmedMatchId === s.id, '比赛已切换，请重新确认后再载入直播任务');
      if (streamingImportNeedsInitialization(s)) {
        requireValue(p.confirmedMatchId === s.id, '请先初始化并存档本场，再使用下一场资料');
        applyCommand(s, { type: 'next-match' });
      }
      p.source = s.match.source;
      p.stage ??= s.match.stage;
      p.mode ??= s.match.mode;
    } // fall through
    case 'update-setup':
    case 'setup': {
      requireValue(!s.match.custom, '自定义赛事禁止导入 OCLR 配置；请逐项设置本场资料');
      if (command.type === 'setup') {
        requireValue(
          !s.mapResults.length && !Object.keys(s.picks).length && !SIDES.some(t => s.bans[t].some(Boolean) || s.series[t] > 0),
          '已有 BP/赛果，请先准备下一场，避免覆盖比赛记录',
        );
      }
      requireValue(!exhibitionOf(s), '请先初始化表演赛，再更换赛事来源');
      const exhibition = command.type === 'import-streaming' && p.stage === 'exhibition' ? normalizeExhibition(p.exhibition) : null;
      const validStage = exhibition || ['group', 'elimination', 'final'].includes(p.stage);
      const modes = exhibition ? ['1v1', '2v2', '3v3', '4v4'] : ['3v3', '4v4'];
      requireValue(text(p.title) && validStage && modes.includes(p.mode) && ['4x3', '16x9'].includes(p.source), '本场设置无效');
      requireValue(p.roundName == null || text(p.roundName, 500), '赛事轮次名称无效');
      const sameFixture = p.fixtureId && p.fixtureId === s.match.fixtureId && p.edition === s.match.edition;
      const roundName = p.fixtureId ? p.roundName?.trim() || (sameFixture ? s.match.roundName : null) : null;
      updatePool(s, p.pool);
      s.match = {
        title: p.title,
        edition: p.edition || null,
        fixtureId: p.fixtureId || null,
        poolId: p.poolId || null,
        provenance: ['oclr', 'oclr-archive', 'oclr-streaming'].includes(p.provenance) ? p.provenance : 'manual',
        stage: p.stage,
        mode: p.mode,
        source: p.source,
        teams: normalizeTeams(p.teams),
        ...(roundName ? { roundName } : {}),
        ...(exhibition ? { exhibition } : {}),
      };
      if (exhibition) {
        s.bpCursor = null;
        s.ex = { team: null, remaining: { a: 0, b: 0 } };
      }
      requireValue(SIDES.every(t => s.series[t] <= targetOf(s)), '现有比分超出该阶段目标，请先校正比分');
      syncWinnerValidity(s);
      if (command.type === 'setup' && s.bpCursor?.mode !== 'roll') s.bpCursor = null;
      return '保存本场队伍与图池';
    }

    case 'clear-records': {
      const kept = { schema: 3, id: s.id, match: s.match, pool: s.pool, auto: s.auto };
      const banCount = banCountOf(s);
      Object.assign(s, {
        series: { a: 0, b: 0 },
        bans: { a: Array.from({ length: banCount }, () => null), b: Array.from({ length: banCount }, () => null) },
        emptyBans: { a: Array.from({ length: banCount }, () => false), b: Array.from({ length: banCount }, () => false) },
        picks: {},
        activePick: null,
        mapResults: [],
        bpCursor: null,
        ex: { team: null, remaining: exhibitionOf(s) ? { a: 0, b: 0 } : { a: 2, b: 2 } },
        ready: { a: false, b: false },
        roll: { a: null, b: null, winner: null, pickFirst: null, banFirst: null },
        warmup: false,
        scene: 'waiting',
        returnScene: null,
        paused: false,
        pauseType: 'normal',
        pauseTeam: null,
        pauseTimer: null,
        resumeAt: null,
        sceneOverride: null,
        winner: null,
        winnerConfirmed: false,
        winnerForced: false,
        skipNextAutoAward: false,
        history: [],
        undo: [],
        commandIds: [],
      });
      Object.assign(s, kept);
      return '已清空比赛记录；保留本场队伍、名单、图池、标题、阶段与自动跟随设置';
    }

    case 'import-custom-config': {
      requireValue(s.match.custom, '外部 JSON 导入仅用于自定义赛事');
      const cfg = p.config;
      requireValue(cfg && typeof cfg === 'object' && !Array.isArray(cfg), '比赛配置内容无效');
      const reset = p.reset === true;
      requireValue(p.reset === undefined || typeof p.reset === 'boolean', '重置选项无效');
      requireValue(p.keepRoomBinding === undefined || typeof p.keepRoomBinding === 'boolean', '房间连接保留选项无效');

      if (reset) {
        const fresh = newCustomSession(contextOf(s));
        if (s.match.logoUpdatedAt) {
          fresh.match.logoUpdatedAt = s.match.logoUpdatedAt;
          fresh.match.logoMode = s.match.logoMode || 'image';
        } else if (s.match.logoMode === 'hidden') {
          fresh.match.logoMode = 'hidden';
        }
        if (typeof s.match.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.match.accentColor)) {
          fresh.match.accentColor = s.match.accentColor;
        }
        if (typeof s.match.showStreamChat === 'boolean') {
          fresh.match.showStreamChat = s.match.showStreamChat;
        }
        if (typeof s.match.showVictoryRecap === 'boolean') {
          fresh.match.showVictoryRecap = s.match.showVictoryRecap;
        }
        if (s.match.ldcS2) {
          fresh.match.ldcS2 = clone(s.match.ldcS2);
        }
        fresh.auto = {
          ...fresh.auto,
          wsUrl: s.auto.wsUrl ?? '',
          bp: s.auto.bp,
          scenes: s.auto.scenes,
          results: s.auto.results,
          ...(p.keepRoomBinding && s.auto.profile === 'stable-tourney' && s.auto.left && s.auto.right
            ? { profile: s.auto.profile, left: s.auto.left, right: s.auto.right }
            : {}),
        };
        Object.assign(s, domain(fresh));
      }

      const hasBpChange = cfg.bpPreset !== undefined || cfg.bpRule !== undefined;
      if (hasBpChange) {
        const nextPreset = cfg.bpPreset ?? null;
        const nextRule = typeof cfg.bpRule === 'string' ? cfg.bpRule.trim() : '';
        requireValue(!(nextPreset && nextRule), '预设流程与文字 BP 规则不能同时配置');
      }

      if (cfg.mode !== undefined) applyCommand(s, { type: 'setting', payload: { field: 'mode', value: cfg.mode } });

      // Clear previous BP rule/preset before reducing banCount when the import replaces BP rules.
      if (cfg.banCount !== undefined && cfg.banCount < banCountOf(s) && hasBpChange && !bpStarted(s)) {
        s.match.bpPreset = null;
        s.match.bpRule = '';
        if (s.bpCursor?.mode === 'rule') s.bpCursor = null;
      }

      for (const field of [
        'title', 'stageName', 'bestOf', 'source', 'banCount', 'allowSameModBan',
        'fmEzMultiplier', 'exEnabled', 'accentColor', 'showStreamChat', 'showVictoryRecap',
      ]) {
        if (cfg[field] !== undefined) {
          applyCommand(s, { type: 'setting', payload: { field, value: cfg[field] } });
        }
      }

      if (cfg.logoUpdatedAt !== undefined) {
        applyCommand(s, { type: 'setting', payload: { field: 'logoUpdatedAt', value: cfg.logoUpdatedAt } });
      }
      if (cfg.logoMode !== undefined) {
        const effectiveMode = cfg.logoMode === 'image' && !s.match.logoUpdatedAt ? 'text' : cfg.logoMode;
        applyCommand(s, { type: 'setting', payload: { field: 'logoMode', value: effectiveMode } });
      }

      if (cfg.teams !== undefined) {
        requireValue(cfg.teams && typeof cfg.teams === 'object' && !Array.isArray(cfg.teams), '队伍资料格式无效');
        const teams = clone(s.match.teams);
        for (const team of SIDES) {
          const patch = cfg.teams[team];
          if (patch === undefined) continue;
          requireValue(patch && typeof patch === 'object' && !Array.isArray(patch), `${team === 'a' ? '左队' : '右队'}资料格式无效`);
          if (patch.id !== undefined) teams[team].id = patch.id;
          if (patch.name !== undefined) teams[team].name = patch.name;
          if (patch.roster !== undefined) teams[team].roster = patch.roster;
          if (patch.flagUpdatedAt !== undefined) {
            if (patch.flagUpdatedAt) teams[team].flagUpdatedAt = patch.flagUpdatedAt;
            else delete teams[team].flagUpdatedAt;
          }
        }
        s.match.teams = normalizeTeams(teams);
      }

      if (cfg.pool !== undefined) {
        updatePool(s, cfg.pool);
      }

      if (cfg.ldcS2 !== undefined && cfg.ldcS2 !== null) {
        applyCommand(s, { type: 'set-ldc-s2', payload: cfg.ldcS2 });
      }

      if (hasBpChange) {
        if (cfg.bpPreset) {
          applyCommand(s, { type: 'set-bp-preset', payload: { value: cfg.bpPreset } });
        } else if (cfg.bpRule !== undefined) {
          if (cfg.bpRule.trim() !== s.match.bpRule || s.match.bpPreset !== null) {
            applyCommand(s, { type: 'set-bp-rule', payload: { value: cfg.bpRule } });
          }
        } else if (cfg.bpPreset === null && s.match.bpPreset !== null) {
          applyCommand(s, { type: 'set-bp-preset', payload: { value: null } });
        }
      }

      s.match.provenance = 'custom-import';
      const label = s.match.title?.trim() || `${s.match.teams.a.name} vs ${s.match.teams.b.name}`;
      return `${reset ? '已初始化并导入' : '已导入'}外部比赛配置：${label}`;
    }

    case 'next-match': {
      requireValue(p.keepRoomBinding === undefined || typeof p.keepRoomBinding === 'boolean', '房间连接保留选项无效');
      const fresh = s.match.custom ? newCustomSession(contextOf(s)) : newSession(contextOf(s));
      if (s.match.custom && s.match.logoUpdatedAt) {
        fresh.match.logoUpdatedAt = s.match.logoUpdatedAt;
        fresh.match.logoMode = s.match.logoMode || 'image';
      } else if (s.match.custom && s.match.logoMode === 'hidden') {
        fresh.match.logoMode = 'hidden';
      }
      if (s.match.custom) {
        if (typeof s.match.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.match.accentColor)) {
          fresh.match.accentColor = s.match.accentColor;
        }
        if (typeof s.match.showStreamChat === 'boolean') {
          fresh.match.showStreamChat = s.match.showStreamChat;
        }
        if (typeof s.match.showVictoryRecap === 'boolean') {
          fresh.match.showVictoryRecap = s.match.showVictoryRecap;
        }
        if (s.match.ldcS2) {
          fresh.match.ldcS2 = clone(s.match.ldcS2);
        }
        if (s.match.ldcS2) {
          fresh.match.ldcS2 = clone(s.match.ldcS2);
        }
      }
      if (p.keepRoomBinding) {
        requireValue(s.auto.profile === 'stable-tourney' && s.auto.left && s.auto.right, '尚未收到 tosu 房间队名');
        fresh.auto = clone(s.auto);
      }
      Object.assign(s, domain(fresh));
      return p.keepRoomBinding ? '已清空比赛记录，保留房间连接与自动跟随设置；此前赛果不补记' : '准备下一场（上一场保留在操作记录 / 本机存档）';
    }

    default:
      throw new Error('未知会话命令');
  }
}

export function transition(state, command, { now = Date.now(), newId: makeId = randomUUID } = {}) {
  requireValue(command && text(command.id, 100) && command.id && Number.isSafeInteger(command.version), '命令 ID / 版本无效');
  if (state.commandIds.includes(command.id)) return state;
  requireValue(command.version === state.version, '会话已被其他操作更新，请核对最新状态后重试');
  state = migrateToV3(state);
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
  next.version++;
  next.commandIds.push(command.id);
  next.commandIds = next.commandIds.slice(-1000);
  const replay = command.type === 'replay-last-map' ? state.mapResults.at(-1) : null;
  next.history.push({
    id: command.id,
    at: isoAt(next),
    version: next.version,
    message,
    source: 'manual',
    ...(command.type === 'winner' ? { changes: [{ type: 'WinnerConfirmed' }] } : {}),
    ...(replay ? { changes: [{ type: 'MapReplayRequested', entryId: replay.entryId, beatmapId: replay.beatmapId }] } : {}),
  });
  next.history = next.history.slice(-300);
  return next;
}

export function observedTransition(state, operation, message, eventId, { undo = true, now = Date.now(), newId: makeId = randomUUID } = {}) {
  state = migrateToV3(state);
  if (state.commandIds.includes(eventId)) return state;
  requireValue(operation.matchId === state.id && operation.version === state.version, '观测目标或版本已变化');
  if (operation.type === 'confirm-result' && (seriesComplete(state) || !automaticResultEligible(state, operation.payload.evidence))) {
    return state;
  }

  const next = clone(state);
  contexts.set(next, { now, newId: makeId });
  const p = operation.payload || {};
  let recordedResult = null;

  switch (operation.type) {
    case 'bind-room':
      Object.assign(next.auto, { profile: 'stable-tourney', left: p.left, right: p.right });
      next.match.teams.a.name = p.left;
      next.match.teams.b.name = p.right;
      break;

    case 'confirm-bp': {
      const action = next.bpCursor?.current;
      requireValue(action, '当前没有待执行的 BP 游标动作');
      const entry = entryOf(next, p.entryId);
      requireValue(entry && entry.mod !== 'TB', '自动 BP 仅应用于图池中的非 TB 谱面');
      requireValue(isPoolEntryAvailable(next, entry.id), '该图已被 Ban、Pick 或已完赛');
      if (action.kind === 'ban') {
        requireValue(next.bans[action.team][action.slot] === null && !next.emptyBans[action.team][action.slot], '该 Ban 槽已有记录');
        if (!allowSameModBanOf(next)) {
          requireValue(
            !['HD', 'HR', 'DT'].includes(entry.mod) ||
            !next.bans[action.team].some(id => entryOf(next, id)?.mod === entry.mod),
            '同队不能重复 Ban 此 mod（NM/FM 例外）',
          );
        }
        next.bans[action.team][action.slot] = entry.id;
        next.bpCursor.current = takeNextBpAction(next);
        delete next.bpCursor.advancedFromResultId;
      } else {
        requireValue(!isTiebreakerScore(next), '已达决胜比分，停止普通 Pick 分配');
        const at = isoAt(next);
        next.picks[entry.id] = { team: action.team, at, source: 'room-map' };
        next.activePick = { entryId: entry.id, team: action.team, at, started: false };
        next.bpCursor.current = null;
        delete next.bpCursor.advancedFromResultId;
      }
      followScene(next, 'mappool');
      break;
    }

    case 'replace-pick': {
      requireValue(next.activePick && !next.activePick.started, '没有未开打的当前 Pick');
      const entry = entryOf(next, p.entryId);
      requireValue(entry && entry.mod !== 'TB', '不能自动替换为非图池或 TB 谱面');
      requireValue(entry.id !== next.activePick.entryId, '谱面未变化');
      requireValue(isPoolEntryAvailable(next, entry.id), '目标谱面不可用');
      const oldEntryId = next.activePick.entryId;
      const team = next.activePick.team;
      delete next.picks[oldEntryId];
      const at = isoAt(next);
      next.picks[entry.id] = { team, at, source: 'room-map' };
      next.activePick = { entryId: entry.id, team, at, started: false };
      next.ex.team = null;
      followScene(next, 'mappool');
      break;
    }

    case 'start-play': {
      if (next.activePick && !next.activePick.started) {
        const pickedEntry = entryOf(next, next.activePick.entryId);
        if (!p.beatmapId || !pickedEntry || pickedEntry.beatmapId === p.beatmapId) {
          next.activePick.started = true;
        }
      }
      followScene(next, 'playing');
      break;
    }

    case 'confirm-result': {
      requireValue(!next.skipNextAutoAward && !next.warmup && !next.paused && !seriesComplete(next) && !next.winnerConfirmed, '当前状态不执行自动计胜');
      const { left, right } = p.scores;
      requireValue([left, right].every(n => Number.isSafeInteger(n) && n >= 0) && left !== right, '最终队分缺失或平分');
      const winner = left > right ? 'a' : 'b';
      recordedResult = applyMapResult(next, {
        entryId: p.entryId ?? null,
        beatmapId: p.beatmapId ?? null,
        mod: p.mod ?? null,
        label: p.label ?? '',
        title: p.title ?? '',
        winner,
        finalScore: { a: left, b: right },
        scoreCalculation: ['fm-ez-v1', 'ex-slots', LDC_S2_RULE].includes(p.scoring?.rule) ? p.scoring : undefined,
        source: 'tosu',
      });
      break;
    }

    case 'retract-auto-result': {
      const index = next.mapResults.findIndex(r => r.id === p.resultId && r.source === 'tosu');
      requireValue(index >= 0, '自动计胜记录已不存在或已人工修改');
      const [removed] = next.mapResults.splice(index, 1);
      if (removed.counted && side(removed.winner)) {
        next.series[removed.winner] = Math.max(0, next.series[removed.winner] - 1);
      }
      if (side(removed.exDeducted)) {
        next.ex.remaining[removed.exDeducted] = Math.min(2, next.ex.remaining[removed.exDeducted] + 1);
      }
      syncWinnerValidity(next);
      break;
    }

    case 'room-return': {
      if (p.clearEx !== false) next.ex.team = null;
      next.skipNextAutoAward = false;
      if (p.clearActivePick !== false) next.activePick = null;
      if (!seriesComplete(next) && !next.winnerConfirmed) {
        if (p.advanceCursor !== false) advanceCursorIfPending(next, next.mapResults.at(-1)?.id ?? null);
        if (!next.paused && !next.warmup) followScene(next, 'mappool');
      }
      break;
    }

    case 'clear-ex':
      next.ex.team = null;
      break;

    case 'scene':
      requireValue(SCENES.includes(p.scene), '显示画面无效');
      followScene(next, p.scene);
      break;

    case 'resume-deadline':
      requireValue(next.paused && next.resumeAt === p.deadline && p.now >= p.deadline, '暂停展示期限已变化');
      next.scene = next.returnScene;
      next.returnScene = null;
      next.paused = false;
      next.pauseTeam = null;
      next.sceneOverride = null;
      next.pauseTimer = null;
      next.resumeAt = null;
      break;

    default:
      throw new Error('未知观测操作');
  }

  if (undo) {
    next.undo.push({ state: domain(state), message });
    next.undo = next.undo.slice(-20);
  }
  next.version++;
  next.commandIds.push(eventId);
  next.commandIds = next.commandIds.slice(-1000);
  next.history.push({
    id: eventId,
    at: isoAt(next),
    version: next.version,
    message,
    source: 'tosu',
    changes: recordedResult
      ? [{ type: 'ResultConfirmed', resultId: recordedResult.id, winner: recordedResult.winner, scores: p.scores }]
      : [{ type: operation.type }],
  });
  next.history = next.history.slice(-300);
  return next;
}

export function observation(state, type, payload = {}) {
  return { matchId: state.id, version: state.version, type, payload };
}
