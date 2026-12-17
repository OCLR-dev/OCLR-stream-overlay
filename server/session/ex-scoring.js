import { entryOf } from './model.js';
import { exEnabledOf } from './rules.js';

const slots = { left: [0, 1, 2], right: [4, 5, 6] };
export const validScore = value => Number.isSafeInteger(value) && value >= 0;

export function poolEntryForFrame(state, frame, preferredEntryId = null) {
  const mapId = frame?.beatmap?.id;
  if (!Number.isSafeInteger(mapId) || mapId <= 0) return null;
  if (state.activePick) {
    const picked = entryOf(state, state.activePick.entryId);
    if (picked?.beatmapId === mapId) return picked;
  }
  if (preferredEntryId) {
    const preferred = entryOf(state, preferredEntryId);
    if (preferred?.beatmapId === mapId) return preferred;
  }
  const matches = (state.pool || []).filter(entry => entry.beatmapId === mapId);
  return matches.length === 1 ? matches[0] : null;
}

export function exObservationContext(state, frame, runMode = null, preferredEntryId = null) {
  const mode = runMode || state.match?.mode;
  if (mode !== '4v4' || !exEnabledOf(state)) return null;
  const mapId = frame?.beatmap?.id;
  if (!Number.isSafeInteger(mapId) || mapId <= 0) return null;
  const entry = poolEntryForFrame(state, frame, preferredEntryId);
  if (entry?.mod === 'TB') return null;
  if ((state.pool || []).length > 0 && !entry) return null;
  return {
    entry: entry || { id: null, beatmapId: mapId, mod: null },
    mapId,
  };
}

export function activeExContext(state, frame, runMode = null, preferredEntryId = null) {
  if (!['a', 'b'].includes(state.ex?.team)) return null;
  const base = exObservationContext(state, frame, runMode, preferredEntryId);
  return base ? { ...base, exTeam: state.ex.team } : null;
}

function contextKey(state, frame, context) {
  const room = frame?.tourney;
  if (context.mapId !== frame?.beatmap?.id || !room?.teams?.left?.trim() || !room.teams.right?.trim()) return null;
  return JSON.stringify([
    state.id,
    context.mapId,
    context.entry?.mod || null,
    state.auto?.wsUrl,
    room.teams.left,
    room.teams.right,
  ]);
}

function fixedPlayers(room) {
  const clients = room.players || [];
  const lineup = Object.entries(slots).flatMap(([side, ids]) => ids.map(ipcId => {
    const matches = clients.filter(player => player.ipcId === ipcId);
    const player = matches[0];
    return matches.length === 1 && player.side === side && Number.isSafeInteger(player.osuId) && player.osuId > 0 ? player : null;
  }));
  return lineup.map(player => player && lineup.filter(other => other?.osuId === player.osuId).length === 1 ? player : null);
}

// Keep one witness per active slot (Client 0-2, 4-6). The start reset must be
// observed in Playing: Ready and the first Playing frames can carry prior scores.
// Observe passively on 4v4 non-TB runs so enabling or switching EX mid-Playing works.
export function observeExScores(previous, state, frame, now, runId = null, runMode = null, preferredEntryId = null) {
  const context = exObservationContext(state, frame, runMode, preferredEntryId);
  if (!context) return null;
  const key = contextKey(state, frame, context);
  const ipc = frame?.tourney?.ipcState;
  if (!key) return null;

  if ([1, 2].includes(ipc)) {
    return { key, at: now, runId: null, players: null, objectCount: null };
  }
  if (previous?.key !== key || now < previous.at || now - previous.at > 5000 ||
      (previous.runId && runId && previous.runId !== runId)) {
    return null;
  }
  if (ipc === 0 && !previous.players) return { ...previous, at: now };
  if (ipc === 4 && previous.players) return { ...previous, at: now, runId: runId ?? previous.runId };
  if (ipc !== 3) return null;

  const objectCount = frame.beatmap.stats?.objects?.total;
  const players = fixedPlayers(frame.tourney).map((player, index) => {
    const old = previous.players?.[index];
    if (!player || !validScore(player.score) || !validScore(player.judgements)) return old ?? null;
    if (!old) {
      return player.score === 0 && player.judgements === 0
        ? { osuId: player.osuId, score: 0, judgements: 0, hadScore: false }
        : null;
    }
    if (old.osuId !== player.osuId || player.judgements < old.judgements ||
        (old.hadScore && player.score === 0)) {
      return old;
    }
    return {
      osuId: player.osuId,
      score: player.score,
      judgements: player.judgements,
      hadScore: old.hadScore || player.score > 0,
    };
  });
  return {
    key,
    at: now,
    runId: runId ?? previous.runId,
    players,
    objectCount: Number.isSafeInteger(objectCount) && objectCount > 0 ? objectCount : previous.objectCount,
  };
}

export function exPlayerScores(state, frame, context, evidence, runId = null) {
  const ipc = frame?.tourney?.ipcState;
  const key = contextKey(state, frame, context);
  if (!key || evidence?.key !== key || !evidence.players || ![3, 4].includes(ipc) ||
      (evidence.runId && runId && evidence.runId !== runId)) {
    return [];
  }
  return fixedPlayers(frame.tourney).flatMap((player, index) => {
    const observed = evidence.players[index];
    if (!player || !observed || player.osuId !== observed.osuId || !validScore(player.score) ||
        !validScore(player.judgements) || player.judgements < observed.judgements ||
        (observed.hadScore && player.score === 0)) {
      return [];
    }
    if (ipc === 3 && (player.score !== observed.score || player.judgements !== observed.judgements)) return [];
    // Ranking can precede some viewers' last judgements. Require full objectCount.
    if (ipc === 4 && player.judgements !== evidence.objectCount) return [];
    return [player];
  });
}

export function exRosterMissing(room, evidence) {
  if (!evidence?.players) return false;
  const players = fixedPlayers(room);
  return evidence.players.some((player, index) => player && players[index]?.osuId !== player.osuId);
}
