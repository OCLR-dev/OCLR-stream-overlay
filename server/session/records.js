import { randomUUID } from 'node:crypto';

const SIDES = ['a', 'b'];
const SCENES = ['waiting', 'roll', 'mappool', 'playing', 'victory', 'pause'];
const PAUSE_TYPES = ['normal', 'technical', 'tactical'];
const REMOVED_LEGACY_KEYS = [
  'rounds', 'currentRoundId', 'currentSelectionId', 'selections', 'results',
  'pendingResults', 'seriesAdjustment', 'incident', 'poolMarks', 'poolChoice',
  'bpHistory', 'planVerification', 'winnerPending', 'exRevision', 'arrived', 'phase',
  'action', 'queue', 'bpFlow', 'rules', 'automationVersion', 'locked',
];

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSide = value => SIDES.includes(value);

function normalizeLegacyScene(scene) {
  if (scene === 'map-result') return 'playing';
  return SCENES.includes(scene) ? scene : 'waiting';
}

function normalizeCursorAction(action) {
  if (!isPlainObject(action)) return null;
  if (!['ban', 'pick'].includes(action.kind) || !isSide(action.team)) return null;
  if (action.kind === 'ban') {
    const slot = [0, 1].includes(action.slot) ? action.slot : 0;
    return { kind: 'ban', team: action.team, slot };
  }
  return {
    kind: 'pick',
    team: action.team,
    slot: null,
    ...(Number.isSafeInteger(action.ordinal) && action.ordinal >= 1 ? { ordinal: action.ordinal } : {}),
  };
}

function clampExRemaining(value, fallback) {
  return [0, 1, 2].includes(value) ? value : fallback;
}

function upgradeLegacyDomain(raw, trail = []) {
  const draft = structuredClone(raw);
  const exhibition = draft.match?.stage === 'exhibition' && draft.match?.exhibition;
  const pool = Array.isArray(draft.pool) ? draft.pool : [];
  const rounds = Array.isArray(draft.rounds) ? draft.rounds : [];

  // Upgrade legacy scene/pause/automation defaults (preserving explicit pause).
  let scene = normalizeLegacyScene(draft.scene);
  let returnScene = draft.returnScene == null ? null : normalizeLegacyScene(draft.returnScene);
  let sceneOverride = draft.sceneOverride
    ? { ...draft.sceneOverride, scene: normalizeLegacyScene(draft.sceneOverride.scene) }
    : null;
  let paused = Boolean(draft.paused) || scene === 'pause';

  if (draft.automationVersion !== 3) {
    const cause = [...trail].reverse().find(item => !item?.state?.locked)?.message;
    const incidental = draft.automationVersion !== 2 && cause &&
      /手动切画面并锁定|已准备本图|人工调整本图|保存本场队伍与图池|已同步本场图池/.test(cause);
    if (draft.locked && incidental) {
      sceneOverride = { scene, until: 'next-match-event' };
    }
    paused = paused || (Boolean(draft.locked) && !incidental);
    if (paused) returnScene ||= scene === 'pause' ? 'waiting' : scene;
  }
  if (paused && !returnScene) returnScene = scene === 'pause' ? 'waiting' : scene;

  const rawAuto = isPlainObject(draft.auto) ? draft.auto : {};
  const auto = {
    ...(rawAuto.wsUrl === null || typeof rawAuto.wsUrl === 'string' ? { wsUrl: rawAuto.wsUrl } : {}),
    bp: typeof rawAuto.bp === 'boolean' ? rawAuto.bp : true,
    scenes: typeof rawAuto.scenes === 'boolean' ? rawAuto.scenes : true,
    results: typeof rawAuto.results === 'boolean' ? rawAuto.results : true,
    profile: ['unverified', 'stable-tourney'].includes(rawAuto.profile) ? rawAuto.profile : 'unverified',
    left: typeof rawAuto.left === 'string' ? rawAuto.left : '',
    right: typeof rawAuto.right === 'string' ? rawAuto.right : '',
    mapDebounceMs: Number.isSafeInteger(rawAuto.mapDebounceMs) && rawAuto.mapDebounceMs > 0 ? rawAuto.mapDebounceMs : 400,
    rankingDebounceMs: Number.isSafeInteger(rawAuto.rankingDebounceMs) && rawAuto.rankingDebounceMs > 0 ? rawAuto.rankingDebounceMs : 250,
  };
  if (draft.automationVersion !== 3 && auto.profile === 'unverified' && !auto.left && !auto.right) {
    auto.bp = true;
    auto.scenes = true;
  }

  // Extract first-class series from recorded rounds + seriesAdjustment.
  const recordedRounds = rounds.filter(round => round?.status === 'recorded');
  const adj = isPlainObject(draft.seriesAdjustment) ? draft.seriesAdjustment : { a: 0, b: 0 };
  const series = {
    a: Math.max(0, recordedRounds.filter(round => round.winner === 'a').length + (Number.isSafeInteger(adj.a) ? adj.a : 0)),
    b: Math.max(0, recordedRounds.filter(round => round.winner === 'b').length + (Number.isSafeInteger(adj.b) ? adj.b : 0)),
  };

  // Extract mapResults from recorded rounds; preserve known v2 EX consumption when exRevision still matches.
  const epochIso = new Date(0).toISOString();
  const seenResultIds = new Set();
  const claimedSelections = new Set();
  const selections = isPlainObject(draft.selections) ? draft.selections : null;
  const exRevision = isPlainObject(draft.exRevision) ? draft.exRevision : null;
  const mapResults = recordedRounds.map(round => {
    const entry = pool.find(item => item.id === round.entryId) || null;
    let id = typeof round.id === 'string' && round.id ? round.id : randomUUID();
    if (seenResultIds.has(id)) id = randomUUID();
    seenResultIds.add(id);
    const winner = isSide(round.winner) ? round.winner : null;
    const finalScore = isPlainObject(round.finalScore) &&
      Number.isSafeInteger(round.finalScore.a) && Number.isSafeInteger(round.finalScore.b)
      ? { a: round.finalScore.a, b: round.finalScore.b }
      : null;
    let exDeducted = null;
    if (typeof round.selectionId === 'string' && round.selectionId && selections && !claimedSelections.has(round.selectionId)) {
      const consumption = selections[round.selectionId]?.consumption;
      if (isPlainObject(consumption) && isSide(consumption.team) &&
          Number.isSafeInteger(consumption.revision) &&
          exRevision?.[consumption.team] === consumption.revision) {
        exDeducted = consumption.team;
        claimedSelections.add(round.selectionId);
      }
    }
    return {
      id,
      entryId: typeof round.entryId === 'string' && round.entryId ? round.entryId : null,
      beatmapId: entry?.beatmapId ?? null,
      mod: entry?.mod ?? null,
      label: entry?.label || '',
      title: entry?.title || '',
      pickedBy: entry?.mod === 'TB' ? null : (isSide(round.pickedBy) ? round.pickedBy : null),
      winner,
      exTeam: isSide(round.exTeam) ? round.exTeam : null,
      finalScore,
      ...(round.scoreCalculation ? { scoreCalculation: structuredClone(round.scoreCalculation) } : {}),
      source: round.resultSource === 'tosu' ? 'tosu' : 'manual',
      counted: isSide(winner),
      exDeducted,
      at: typeof round.at === 'string' && round.at ? round.at : epochIso,
    };
  });

  // Extract bans, emptyBans, picks and merge final visible poolMarks state.
  const bans = {
    a: [draft.bans?.a?.[0] ?? null, draft.bans?.a?.[1] ?? null],
    b: [draft.bans?.b?.[0] ?? null, draft.bans?.b?.[1] ?? null],
  };
  const emptyBans = {
    a: [Boolean(draft.emptyBans?.a?.[0]), Boolean(draft.emptyBans?.a?.[1])],
    b: [Boolean(draft.emptyBans?.b?.[0]), Boolean(draft.emptyBans?.b?.[1])],
  };
  const picks = {};
  for (const round of rounds) {
    if (!round || round.status === 'void' || typeof round.entryId !== 'string' || !round.entryId) continue;
    const entry = pool.find(item => item.id === round.entryId);
    if (entry?.mod === 'TB') continue;
    if (!isSide(round.pickedBy)) continue;
    picks[round.entryId] = {
      team: round.pickedBy,
      at: typeof round.at === 'string' && round.at ? round.at : epochIso,
      source: round.source === 'room-map' ? 'room-map' : 'manual',
    };
  }

  const clearEntryFromBans = entryId => {
    for (const team of SIDES) {
      for (const slot of [0, 1]) {
        if (bans[team][slot] === entryId) bans[team][slot] = null;
      }
    }
  };
  const finalMarks = new Map();
  for (const mark of Array.isArray(draft.poolMarks) ? draft.poolMarks : []) {
    if (mark && typeof mark.entryId === 'string' && mark.entryId) finalMarks.set(mark.entryId, mark);
  }
  // Pass 1: apply open/picked marks and free any ban slots moved to another status or team.
  for (const [entryId, mark] of finalMarks) {
    if (mark.status === 'open') {
      clearEntryFromBans(entryId);
      delete picks[entryId];
    } else if (mark.status === 'picked' && isSide(mark.team)) {
      clearEntryFromBans(entryId);
      picks[entryId] = {
        team: mark.team,
        at: picks[entryId]?.at || epochIso,
        source: 'manual',
      };
    } else if (mark.status === 'banned' && isSide(mark.team)) {
      delete picks[entryId];
      if (!bans[mark.team].includes(entryId)) clearEntryFromBans(entryId);
    }
  }
  // Pass 2: assign final banned entries after all freed slots are available.
  for (const [entryId, mark] of finalMarks) {
    if (mark.status === 'banned' && isSide(mark.team) && !bans[mark.team].includes(entryId)) {
      const freeSlot = [0, 1].find(slot => bans[mark.team][slot] === null);
      if (freeSlot !== undefined) {
        bans[mark.team][freeSlot] = entryId;
        emptyBans[mark.team][freeSlot] = false;
      }
    }
  }

  // Extract activePick only if currentRound was still prepared or playing (independent of display marks).
  const current = rounds.find(round => round?.id === draft.currentRoundId) || null;
  let activePick = null;
  if (current && ['prepared', 'playing'].includes(current.status) &&
      typeof current.entryId === 'string' && current.entryId) {
    const entry = pool.find(item => item.id === current.entryId);
    const pickTeam = picks[current.entryId]?.team ?? (isSide(current.pickedBy) ? current.pickedBy : null);
    if (entry?.mod !== 'TB' && isSide(pickTeam)) {
      activePick = {
        entryId: current.entryId,
        team: pickTeam,
        at: picks[current.entryId]?.at || (typeof current.at === 'string' && current.at ? current.at : epochIso),
        started: current.status === 'playing',
      };
    }
  }

  // Extract bpCursor from action / queue / bpFlow.
  const currentAction = normalizeCursorAction(draft.action);
  const queueActions = (Array.isArray(draft.queue) ? draft.queue : [])
    .map(normalizeCursorAction)
    .filter(Boolean);
  let bpCursor = null;
  if (currentAction || queueActions.length || isPlainObject(draft.bpFlow)) {
    const mode = draft.bpFlow?.mode === 'roll' ? 'roll' : draft.bpFlow?.mode === 'rule' ? 'rule' : 'manual';
    bpCursor = {
      mode,
      banFirst: isSide(draft.bpFlow?.banFirst) ? draft.bpFlow.banFirst : (isSide(draft.roll?.banFirst) ? draft.roll.banFirst : null),
      pickFirst: isSide(draft.bpFlow?.pickFirst) ? draft.bpFlow.pickFirst : (isSide(draft.roll?.pickFirst) ? draft.roll.pickFirst : null),
      current: currentAction,
      queue: queueActions,
      nextPair: Number.isSafeInteger(draft.bpFlow?.nextPair) && draft.bpFlow.nextPair >= 1 ? draft.bpFlow.nextPair : 2,
      ...(draft.bpFlow?.preset ? { preset: draft.bpFlow.preset } : {}),
      ...(isSide(draft.bpFlow?.repeatTeam) ? { repeatTeam: draft.bpFlow.repeatTeam } : {}),
    };
  }

  // Extract EX.
  const defaultRemaining = exhibition ? 0 : 2;
  const ex = {
    team: !exhibition && isSide(draft.ex?.team) ? draft.ex.team : null,
    remaining: {
      a: clampExRemaining(draft.ex?.remaining?.a, defaultRemaining),
      b: clampExRemaining(draft.ex?.remaining?.b, defaultRemaining),
    },
  };

  // Extract winner & winnerConfirmed (drop winnerPending).
  let winner = null;
  let winnerConfirmed = false;
  if (isSide(draft.winner)) {
    winner = draft.winner;
    winnerConfirmed = true;
  } else if (draft.phase === 'winner' && !draft.winnerPending && draft.winner === null) {
    winner = null;
    winnerConfirmed = true;
  }

  const pauseType = PAUSE_TYPES.includes(draft.pauseType) ? draft.pauseType : 'normal';
  const pauseTeam = pauseType === 'tactical' && isSide(draft.pauseTeam) ? draft.pauseTeam : null;

  const roll = {
    a: Number.isSafeInteger(draft.roll?.a) && draft.roll.a >= 0 ? draft.roll.a : null,
    b: Number.isSafeInteger(draft.roll?.b) && draft.roll.b >= 0 ? draft.roll.b : null,
    winner: isSide(draft.roll?.winner) ? draft.roll.winner : null,
    pickFirst: isSide(draft.roll?.pickFirst) ? draft.roll.pickFirst : null,
    banFirst: isSide(draft.roll?.banFirst) ? draft.roll.banFirst : null,
  };

  return {
    schema: 3,
    id: draft.id,
    match: draft.match,
    pool,
    series,
    bans,
    emptyBans,
    picks,
    activePick,
    mapResults,
    bpCursor,
    ex,
    ready: { a: Boolean(draft.ready?.a), b: Boolean(draft.ready?.b) },
    roll,
    warmup: Boolean(draft.warmup),
    scene,
    returnScene,
    paused,
    pauseType,
    pauseTeam,
    pauseTimer: draft.pauseTimer ?? null,
    resumeAt: Number.isSafeInteger(draft.resumeAt) ? draft.resumeAt : null,
    sceneOverride,
    winner,
    winnerConfirmed,
    winnerForced: false,
    skipNextAutoAward: Boolean(draft.skipNextAutoAward),
    auto,
  };
}

export function migrateToV3(input) {
  if (!isPlainObject(input)) throw new Error('INVALID_SESSION_SCHEMA');
  if (input.schema === 3) return input;
  if (input.schema !== 1 && input.schema !== 2) throw new Error('INVALID_SESSION_SCHEMA');

  const oldUndo = Array.isArray(input.undo) ? input.undo : [];
  const upgraded = upgradeLegacyDomain(input, oldUndo);
  return {
    ...upgraded,
    version: Number.isSafeInteger(input.version) ? input.version : 0,
    history: Array.isArray(input.history) ? structuredClone(input.history) : [],
    undo: oldUndo.map((item, index) => ({
      message: typeof item?.message === 'string' ? item.message : '',
      state: upgradeLegacyDomain(item?.state || {}, oldUndo.slice(0, index)),
    })),
    commandIds: Array.isArray(input.commandIds) ? structuredClone(input.commandIds) : [],
  };
}

export function validateSessionV3(session) {
  const check = (ok, reason) => { if (!ok) throw new Error(`INVALID_SESSION_V3: ${reason}`); };

  const validateAction = (action, label, maxBans = 2) => {
    check(isPlainObject(action), `${label} object`);
    check(['ban', 'pick'].includes(action.kind) && isSide(action.team), `${label} kind/team`);
    if (action.kind === 'ban') check(Number.isSafeInteger(action.slot) && action.slot >= 0 && action.slot < maxBans, `${label} ban slot`);
    else check(action.slot === null || action.slot === undefined, `${label} pick slot`);
  };

  const validateDomain = state => {
    check(isPlainObject(state), 'state object');
    check(state.schema === 3, 'schema');
    check(typeof state.id === 'string' && state.id.length > 0, 'id');
    for (const legacy of REMOVED_LEGACY_KEYS) {
      check(!Object.hasOwn(state, legacy), `legacy field ${legacy}`);
    }
    check(isPlainObject(state.match) && isPlainObject(state.match.teams), 'match');
    check(typeof state.match.title === 'string' && typeof state.match.stage === 'string' &&
      typeof state.match.mode === 'string' && typeof state.match.source === 'string', 'match fields');
    if (state.match.custom) {
      check(state.match.exEnabled === undefined || typeof state.match.exEnabled === 'boolean', 'match.exEnabled');
      check(state.match.fmEzMultiplier === undefined ||
        (typeof state.match.fmEzMultiplier === 'number' && Number.isFinite(state.match.fmEzMultiplier) &&
          state.match.fmEzMultiplier >= 1 && state.match.fmEzMultiplier <= 3), 'match.fmEzMultiplier');
      check(state.match.banCount === undefined ||
        (Number.isSafeInteger(state.match.banCount) && state.match.banCount >= 0 && state.match.banCount <= 4), 'match.banCount');
      check(state.match.allowSameModBan === undefined || typeof state.match.allowSameModBan === 'boolean', 'match.allowSameModBan');
      check(state.match.logoMode === undefined || ['text', 'image', 'hidden'].includes(state.match.logoMode), 'match.logoMode');
      check(state.match.logoUpdatedAt === undefined || state.match.logoUpdatedAt === null || typeof state.match.logoUpdatedAt === 'string', 'match.logoUpdatedAt');
      check(state.match.accentColor === undefined || (typeof state.match.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(state.match.accentColor)), 'match.accentColor');
      check(state.match.showStreamChat === undefined || typeof state.match.showStreamChat === 'boolean', 'match.showStreamChat');
      check(state.match.showVictoryRecap === undefined || typeof state.match.showVictoryRecap === 'boolean', 'match.showVictoryRecap');
      if (state.match.ldcS2 !== undefined) {
        const ldc = state.match.ldcS2;
        check(isPlainObject(ldc), 'match.ldcS2');
        check(typeof ldc.enabled === 'boolean', 'match.ldcS2.enabled');
        check(['r1', 'r2', 'finals', 'gf'].includes(ldc.round), 'match.ldcS2.round');
        check(ldc.officialRulesVerified === undefined || typeof ldc.officialRulesVerified === 'boolean', 'match.ldcS2.officialRulesVerified');
        check(ldc.allowEstimateAutoAward === undefined || typeof ldc.allowEstimateAutoAward === 'boolean', 'match.ldcS2.allowEstimateAutoAward');
        check(ldc.dataset === null || (isPlainObject(ldc.dataset) && Array.isArray(ldc.dataset.players)), 'match.ldcS2.dataset');
        check(Array.isArray(ldc.bindings), 'match.ldcS2.bindings');
        check(ldc.mask === undefined || (isPlainObject(ldc.mask) &&
          (ldc.mask.align === undefined || ['top-center', 'top-right'].includes(ldc.mask.align)) &&
          (ldc.mask.opacity === undefined || (Number.isSafeInteger(ldc.mask.opacity) && ldc.mask.opacity >= 40 && ldc.mask.opacity <= 100))), 'match.ldcS2.mask');
      }
    }
    const expectedBans = state.match.custom && Number.isSafeInteger(state.match.banCount) ? state.match.banCount : 2;
    for (const team of SIDES) {
      const info = state.match.teams[team];
      check(isPlainObject(info) && typeof info.name === 'string' && Array.isArray(info.roster) &&
        (info.flagUpdatedAt === undefined || info.flagUpdatedAt === null || typeof info.flagUpdatedAt === 'string'), `match.teams.${team}`);
    }
    check(Array.isArray(state.pool), 'pool');
    check(isPlainObject(state.series) && SIDES.every(t => Number.isSafeInteger(state.series[t]) && state.series[t] >= 0), 'series');
    check(isPlainObject(state.bans) && SIDES.every(t => Array.isArray(state.bans[t]) && state.bans[t].length === expectedBans &&
      state.bans[t].every(v => v === null || (typeof v === 'string' && v.length > 0))), 'bans');
    check(isPlainObject(state.emptyBans) && SIDES.every(t => Array.isArray(state.emptyBans[t]) && state.emptyBans[t].length === expectedBans &&
      state.emptyBans[t].every(v => typeof v === 'boolean')), 'emptyBans');
    check(isPlainObject(state.picks), 'picks');
    for (const [entryId, pick] of Object.entries(state.picks)) {
      check(entryId.length > 0 && isPlainObject(pick) && isSide(pick.team) &&
        typeof pick.at === 'string' && ['manual', 'room-map'].includes(pick.source), 'pick record');
    }
    check(state.activePick === null || (isPlainObject(state.activePick) &&
      typeof state.activePick.entryId === 'string' && state.activePick.entryId.length > 0 &&
      isSide(state.activePick.team) && typeof state.activePick.at === 'string' &&
      typeof state.activePick.started === 'boolean'), 'activePick');
    check(Array.isArray(state.mapResults), 'mapResults');
    const resultIds = new Set();
    for (const result of state.mapResults) {
      check(isPlainObject(result) && typeof result.id === 'string' && result.id.length > 0 && !resultIds.has(result.id), 'mapResult id');
      resultIds.add(result.id);
      check(result.entryId === null || typeof result.entryId === 'string', 'mapResult entryId');
      check(result.beatmapId === null || (Number.isSafeInteger(result.beatmapId) && result.beatmapId > 0), 'mapResult beatmapId');
      check(result.pickedBy === null || isSide(result.pickedBy), 'mapResult pickedBy');
      check(result.winner === null || isSide(result.winner), 'mapResult winner');
      check(result.exTeam === null || isSide(result.exTeam), 'mapResult exTeam');
      check(result.finalScore === null || (isPlainObject(result.finalScore) &&
        Number.isSafeInteger(result.finalScore.a) && result.finalScore.a >= 0 &&
        Number.isSafeInteger(result.finalScore.b) && result.finalScore.b >= 0), 'mapResult finalScore');
      check(['tosu', 'manual'].includes(result.source), 'mapResult source');
      check(typeof result.counted === 'boolean', 'mapResult counted');
      check(result.exDeducted === null || isSide(result.exDeducted), 'mapResult exDeducted');
      check(typeof result.at === 'string', 'mapResult at');
    }
    if (state.bpCursor !== null) {
      check(isPlainObject(state.bpCursor), 'bpCursor');
      check(['roll', 'manual', 'rule'].includes(state.bpCursor.mode), 'bpCursor mode');
      check(state.bpCursor.banFirst === null || isSide(state.bpCursor.banFirst), 'bpCursor banFirst');
      check(state.bpCursor.pickFirst === null || isSide(state.bpCursor.pickFirst), 'bpCursor pickFirst');
      if (state.bpCursor.current !== null) validateAction(state.bpCursor.current, 'bpCursor.current', expectedBans);
      check(Array.isArray(state.bpCursor.queue), 'bpCursor queue');
      for (const item of state.bpCursor.queue) validateAction(item, 'bpCursor.queue item', expectedBans);
      check(Number.isSafeInteger(state.bpCursor.nextPair) && state.bpCursor.nextPair >= 1, 'bpCursor nextPair');
      check(state.bpCursor.advancedFromResultId === undefined || state.bpCursor.advancedFromResultId === null ||
        (typeof state.bpCursor.advancedFromResultId === 'string' && state.bpCursor.advancedFromResultId.length > 0), 'bpCursor advancedFromResultId');
      check(state.bpCursor.repeatTeam === undefined || state.bpCursor.repeatTeam === null || isSide(state.bpCursor.repeatTeam), 'bpCursor repeatTeam');
      check(state.bpCursor.preset === undefined || state.bpCursor.preset === null || typeof state.bpCursor.preset === 'string', 'bpCursor preset');
    }
    check(isPlainObject(state.ex) && (state.ex.team === null || isSide(state.ex.team)) &&
      isPlainObject(state.ex.remaining) && SIDES.every(t => [0, 1, 2].includes(state.ex.remaining[t])), 'ex');
    check(SCENES.includes(state.scene), 'scene');
    check(state.returnScene === null || SCENES.includes(state.returnScene), 'returnScene');
    check(typeof state.paused === 'boolean', 'paused');
    check(PAUSE_TYPES.includes(state.pauseType), 'pauseType');
    check(state.pauseTeam === null || isSide(state.pauseTeam), 'pauseTeam');
    check(state.winner === null || isSide(state.winner), 'winner');
    check(typeof state.winnerConfirmed === 'boolean', 'winnerConfirmed');
    check(state.winnerForced === undefined || typeof state.winnerForced === 'boolean', 'winnerForced');
    check(typeof state.skipNextAutoAward === 'boolean', 'skipNextAutoAward');
    check(typeof state.warmup === 'boolean', 'warmup');
    check(isPlainObject(state.ready) && SIDES.every(t => typeof state.ready[t] === 'boolean'), 'ready');
    check(isPlainObject(state.roll) &&
      SIDES.every(t => state.roll[t] === null || (Number.isSafeInteger(state.roll[t]) && state.roll[t] >= 0)) &&
      ['winner', 'pickFirst', 'banFirst'].every(f => state.roll[f] === null || isSide(state.roll[f])), 'roll');
    check(isPlainObject(state.auto) &&
      (state.auto.wsUrl === undefined || state.auto.wsUrl === null || typeof state.auto.wsUrl === 'string') &&
      typeof state.auto.bp === 'boolean' &&
      typeof state.auto.scenes === 'boolean' &&
      typeof state.auto.results === 'boolean' &&
      ['unverified', 'stable-tourney'].includes(state.auto.profile) &&
      typeof state.auto.left === 'string' &&
      typeof state.auto.right === 'string' &&
      Number.isSafeInteger(state.auto.mapDebounceMs) && state.auto.mapDebounceMs > 0 &&
      Number.isSafeInteger(state.auto.rankingDebounceMs) && state.auto.rankingDebounceMs > 0, 'auto');
  };

  validateDomain(session);
  check(Number.isSafeInteger(session.version) && session.version >= 0, 'version');
  check(Array.isArray(session.history), 'history');
  check(Array.isArray(session.undo), 'undo');
  check(Array.isArray(session.commandIds), 'commandIds');
  for (const item of session.undo) {
    check(isPlainObject(item) && typeof item.message === 'string', 'undo item');
    validateDomain(item.state);
  }
  return session;
}
