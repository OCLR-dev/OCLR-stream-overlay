import { activeExContext, exPlayerScores, poolEntryForFrame, validScore } from './ex-scoring.js';
import { fmEzMultiplierOf } from './rules.js';
import { evaluateLdcRoom } from './ldc-s2.js';

const SIDES = ['left', 'right'];

export function easyMod(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const mods = value.toUpperCase().replace(/[\s+]/g, '');
  if (mods === 'NONE') return false;
  if (!/^(?:NM|NF|EZ|HD|HR|DT|NC|HT|DC|SD|PF|FL|SO|V2|RX|AP|AT|TD)+$/.test(mods)) return null;
  return mods.includes('EZ');
}

function boostScore(score, multiplier) {
  const adjusted = multiplier === 1.5 ? score + Math.round(score / 2) : Math.round(score * multiplier);
  return validScore(adjusted) ? adjusted : null;
}

const playerKey = player => `${player.side}:${player.osuId}`;

function fmPlayingKey(state, frame, runId = null, preferredEntryId = null) {
  if (fmEzMultiplierOf(state) <= 1) return null;
  const room = frame?.tourney;
  if (room?.ipcState !== 3 || !room.teams?.left || !room.teams?.right) return null;
  const entry = poolEntryForFrame(state, frame, preferredEntryId);
  if (entry?.mod !== 'FM') return null;
  return JSON.stringify([state.id, state.warmup, runId || null, entry.id, entry.beatmapId, room.teams.left, room.teams.right]);
}

// A blank Mods field can outlive several Playing frames. Keep positively
// identified EZ players for this attempt while their scores continue to move.
export function observeFmPlayingMods(previous, state, frame, now, runId = null, preferredEntryId = null) {
  const key = fmPlayingKey(state, frame, runId, preferredEntryId);
  if (!key) return null;
  const continuous = previous?.key === key && now >= previous.at && now - previous.at <= 5000;
  const ezPlayers = new Set(continuous ? previous.ezPlayers : []);
  for (const player of frame.tourney.players || []) {
    if (!(player.osuId > 0) || !SIDES.includes(player.side)) continue;
    const ez = easyMod(player.mods);
    if (ez === true) ezPlayers.add(playerKey(player));
    if (ez === false) ezPlayers.delete(playerKey(player));
  }
  return { key, at: now, ezPlayers };
}

function adjustedScore(player, fm, playingEzPlayers, multiplier = 1.5) {
  const ez = fm && multiplier > 1 ? easyMod(player.mods) ?? (playingEzPlayers ? playingEzPlayers.has(playerKey(player)) : null) : false;
  if (!validScore(player.score) || ez === null) return null;
  // Round each player's half point up before summing (1.5x keeps exact legacy rounding).
  const score = ez
    ? (multiplier === 1.5 ? player.score + Math.round(player.score / 2) : Math.round(player.score * multiplier))
    : player.score;
  return validScore(score) ? score : null;
}

// Playing can use observed EZ Mods with current scores. Ranking and result
// recording always use the actual frame and validate complete FM input.
export function competitionScore(state, frame, exEvidence, playingEzPlayers, runMode = null, runId = null, preferredEntryId = null, runPlayers = null, ldcLock = null) {
  // A null lock on an observed run means it started with normal scoring.
  if (state?.match?.custom && (runId ? ldcLock : state.match.ldcS2?.enabled)) {
    return evaluateLdcRoom(state, frame, ldcLock, runId);
  }
  if (runId && state.match.ldcS2?.enabled) {
    state = { ...state, match: { ...state.match, ldcS2: { enabled: false } } };
  }
  const room = frame?.tourney;
  const rawTotalScore = Object.fromEntries(SIDES.map(side => [side, validScore(room?.totalScore?.[side]) ? room.totalScore[side] : null]));
  const multiplier = fmEzMultiplierOf(state);
  const ex = activeExContext(state, frame, runMode, preferredEntryId);
  if (ex) {
    const fm = ex.entry?.mod === 'FM' && multiplier > 1;
    const players = exPlayerScores(state, frame, ex, exEvidence, runId).map(player => ({
      ipcId: player.ipcId,
      osuId: player.osuId,
      side: player.side,
      mods: player.mods ?? null,
      rawScore: player.score,
      score: adjustedScore(player, fm, playingEzPlayers, multiplier),
    }));
    const totalScore = Object.fromEntries(SIDES.map(side => {
      const members = players.filter(player => player.side === side);
      const sum = members.reduce((total, player) => total + player.score, 0);
      return [side, members.length === 3 && members.every(player => validScore(player.score)) && validScore(sum) ? sum : null];
    }));
    const missing = SIDES.some(side => totalScore[side] === null);
    const reason = missing
      ? room?.ipcState === 4
        ? 'EX 六路成绩尚未齐全，等待结算；仍缺失时请按裁判确认的结果记胜。'
        : '等待 EX 上场选手的本图分数，请核对红队 Client 0–2、蓝队 Client 4–6。'
      : null;
    return { rule: 'ex-slots', fm, ...(fm ? { multiplier } : {}), entryId: ex.entry?.id ?? null, totalScore, rawTotalScore, players, reason };
  }

  const entry = poolEntryForFrame(state, frame, preferredEntryId);
  if (!entry?.mod) {
    return {
      rule: 'unknown',
      totalScore: rawTotalScore,
      rawTotalScore,
      reason: SIDES.some(side => rawTotalScore[side] !== null) ? '图池分组未确认，显示房间原始队分' : null,
    };
  }
  if (entry.mod !== 'FM' || multiplier <= 1) return { rule: 'client', totalScore: rawTotalScore, rawTotalScore, reason: null };

  const active = (room?.players || []).filter(player => player.osuId > 0);
  const ids = new Set();
  const players = active.map(player => {
    const duplicate = ids.has(player.osuId);
    ids.add(player.osuId);
    return {
      osuId: player.osuId,
      side: player.side,
      mods: player.mods ?? null,
      rawScore: player.score ?? null,
      score: duplicate ? null : adjustedScore(player, true, playingEzPlayers, multiplier),
    };
  }).sort((a, b) => a.osuId - b.osuId);

  const totalScore = Object.fromEntries(SIDES.map(side => {
    const members = players.filter(player => player.side === side);
    if (playingEzPlayers) {
      const raw = rawTotalScore[side];
      if (raw === null) return [side, null];
      const boosted = members.filter(player => player.score > player.rawScore);
      const ezRaw = boosted.reduce((sum, player) => sum + player.rawScore, 0);
      const total = raw + boosted.reduce((sum, player) => sum + (player.score - player.rawScore), 0);
      // The room aggregate and client scores can arrive on different ticks.
      // A bonus from scores larger than the entire team total belongs elsewhere.
      return [side, ezRaw <= raw && validScore(total) ? total : raw];
    }
    const rawSum = members.reduce((sum, player) => sum + player.rawScore, 0);
    const sum = members.reduce((total, player) => total + player.score, 0);
    const complete = members.length > 0 && players.every(player => SIDES.includes(player.side)) &&
      members.every(player => validScore(player.rawScore) && validScore(player.score)) &&
      validScore(rawSum) && rawSum === rawTotalScore[side] && validScore(sum);
    if (complete) return [side, sum];

    // If a player left the room/results screen early right after finishing,
    // use this run's Playing observations when the EZ bonus is uniquely determined.
    if (runPlayers && room?.scoreVisible === true && rawTotalScore[side] !== null &&
        players.every(player => SIDES.includes(player.side))) {
      const presentActive = members.filter(member => {
        if (member.rawScore > 0) return true;
        if (runPlayers.has(`${side}:${member.osuId}`)) return true;
        const rawClient = active.find(c => c.osuId === member.osuId && c.side === side);
        return validScore(rawClient?.judgements) && rawClient.judgements > 0;
      });
      if (presentActive.length > 0 && presentActive.every(member => validScore(member.rawScore) && validScore(member.score))) {
        const presentRawSum = presentActive.reduce((acc, member) => acc + member.rawScore, 0);
        const presentIds = new Set(presentActive.map(member => member.osuId));
        const departed = [...runPlayers.values()].filter(player =>
          player.side === side && !presentIds.has(player.osuId) && validScore(player.score) && player.score > 0,
        );
        const delta = rawTotalScore[side] - presentRawSum;
        const departedMinSum = departed.reduce((acc, player) => acc + player.score, 0);
        if (departed.length > 0 && delta > 0 && delta >= departedMinSum) {
          const presentBonus = presentActive.reduce((acc, member) => acc + (member.score - member.rawScore), 0);
          if (departed.every(player => player.ez === false)) {
            const total = rawTotalScore[side] + presentBonus;
            return [side, validScore(total) ? total : null];
          }
          if (departed.length === 1 && departed[0].ez === true) {
            const boosted = boostScore(delta, multiplier);
            const total = boosted !== null ? rawTotalScore[side] + presentBonus + (boosted - delta) : null;
            return [side, validScore(total) ? total : null];
          }
        }
      }
    }
    return [side, null];
  }));

  return {
    rule: 'fm-ez-v1',
    multiplier,
    entryId: entry.id,
    totalScore,
    rawTotalScore,
    players,
    reason: playingEzPlayers || SIDES.every(side => totalScore[side] !== null)
      ? null
      : 'FM 选手分数或 Mods 不完整，暂无法计算 EZ 加成后的队分，请等待数据恢复或人工核对赛果',
  };
}

export function scoringLive(state, live, exEvidence, fmPlayingMods, runMode = null, runId = null, preferredEntryId = null, runPlayers = null, ldcLock = null) {
  const frame = live.tosu.data;
  if (!frame?.tourney) return live;
  const playingEzPlayers = frame.tourney.ipcState === 3
    ? (fmPlayingMods?.key === fmPlayingKey(state, frame, runId, preferredEntryId) ? fmPlayingMods.ezPlayers : new Set())
    : undefined;
  const score = competitionScore(state, frame, exEvidence, playingEzPlayers, runMode, runId, preferredEntryId, runPlayers, ldcLock);
  return {
    ...live,
    tosu: { ...live.tosu, data: { ...frame, tourney: { ...frame.tourney, competitionScore: score } } },
    note: [3, 4].includes(frame.tourney.ipcState) && score.reason ? `${live.note}。${score.reason}` : live.note,
  };
}
