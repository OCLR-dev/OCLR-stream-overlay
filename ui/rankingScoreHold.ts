import type { CompetitionScore, Envelope } from './session';

export interface RankingScoreHold {
  key: string;
  mapId: number;
  scoreRule?: string;
  scores: { left: number; right: number } | null;
  ldcCalculation?: CompetitionScore | null;
}

const complete = (score: { left: number | null | undefined; right: number | null | undefined }): score is { left: number; right: number } =>
  [score.left, score.right].every(value => Number.isSafeInteger(value) && value! >= 0);

// Display memory only: it cannot award a win or change a saved result.
export function retainRankingScores(
  envelope: Envelope | null | undefined,
  connection: string | undefined,
  scene: string,
  previous: RankingScoreHold | null,
): RankingScoreHold | null {
  const session = envelope?.session;
  if (!session || !['playing', 'map-result'].includes(scene)) return null;
  const source = envelope.live.tosu;
  const room = source.data?.tourney;
  if (room?.ipcState === 3) return null;
  const activeEntry = !session.warmup && session.activePick
    ? session.pool.find(value => value.id === session.activePick!.entryId)
    : undefined;
  // An unstarted activePick (including a newly prepared map or replay-last-map)
  // clears any prior Ranking hold once the room is not displaying Ranking.
  if (session.activePick && !session.activePick.started && room?.ipcState !== 4) return null;
  const rawMapId = source.data?.beatmap.id ?? null;
  const liveMapId = typeof rawMapId === 'number' && Number.isSafeInteger(rawMapId) && rawMapId > 0 ? rawMapId : null;
  const mapId = activeEntry?.beatmapId || liveMapId || previous?.mapId;
  if (!mapId) return null;
  const savedResult = !session.warmup && !session.activePick
    ? [...(session.mapResults || [])].reverse().find(item =>
      item.beatmapId === mapId || (item.entryId !== null && session.pool.find(e => e.id === item.entryId)?.beatmapId === mapId))
    : undefined;
  const scoreRule = room?.competitionScore?.rule ?? previous?.scoreRule;
  const key = JSON.stringify([session.id, !!session.warmup, mapId, session.auto.left, session.auto.right, scoreRule]);
  let scores: { left: number; right: number } | null = null;
  if (savedResult?.finalScore) {
    const saved = { left: savedResult.finalScore.a, right: savedResult.finalScore.b };
    if (complete(saved)) scores = saved;
  }
  const totals = room?.competitionScore?.totalScore ?? room?.totalScore;
  const isLiveRanking = connection === 'synced' && source.status === 'live' && room?.ipcState === 4 && liveMapId === mapId;
  if (!scores && isLiveRanking && room.scoreVisible !== false && totals && complete(totals)) {
    scores = totals;
  }
  // Hold LDC S2 per-player Ranking breakdown only while live on the same Ranking screen
  // (e.g. during Ranking scoreVisible fade), and clear immediately on disconnect/stale/map change.
  let ldcCalculation: CompetitionScore | null = null;
  if (isLiveRanking && room.competitionScore?.rule === 'ldc-s2-v3.1') {
    if (room.scoreVisible !== false && (room.competitionScore.players?.length ?? 0) > 0) {
      ldcCalculation = room.competitionScore;
    } else if (previous?.key === key && previous.ldcCalculation) {
      ldcCalculation = previous.ldcCalculation;
    }
  }
  if (scores || ldcCalculation) {
    if (previous?.key === key &&
      previous.scores?.left === scores?.left &&
      previous.scores?.right === scores?.right &&
      previous.ldcCalculation === ldcCalculation) {
      return previous;
    }
    return { key, mapId, scoreRule, scores: scores ? { ...scores } : null, ldcCalculation };
  }
  return previous?.key === key && previous.scores ? { ...previous, ldcCalculation: null } : null;
}
