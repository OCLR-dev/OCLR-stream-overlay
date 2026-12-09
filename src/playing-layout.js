// Shared by the browser cutouts and the local OBS scene follower.
/** @param {string} mode @param {string | null} exTeam @param {boolean} tiebreaker
 * @returns {{count: number, ex: boolean, format: 'normal' | 'ex' | 'tb'}} */
export function playingLayout(mode, exTeam, tiebreaker) {
  const ex = !tiebreaker && (exTeam === 'a' || exTeam === 'b');
  return { count: Number.parseInt(mode, 10) - Number(ex), ex, format: tiebreaker ? 'tb' : ex ? 'ex' : 'normal' };
}

/** @param {{activePick?: {entryId: string} | null, currentRoundId?: string | null, rounds?: {id: string, entryId: string}[], pool: {id: string, mod: string, beatmapId?: number}[]}} session
 * @param {number | null} [liveBeatmapId] */
export function currentPoolEntry(session, liveBeatmapId = null) {
  if (session.activePick) {
    const entry = session.pool?.find(item => item.id === session.activePick.entryId);
    if (entry) return entry;
  }
  if (Number.isSafeInteger(liveBeatmapId) && liveBeatmapId > 0) {
    const matches = (session.pool || []).filter(item => item.beatmapId === liveBeatmapId);
    if (matches.length === 1) return matches[0];
  }
  if (Array.isArray(session.rounds) && session.currentRoundId) {
    const round = session.rounds.find(item => item.id === session.currentRoundId);
    return round && session.pool?.find(entry => entry.id === round.entryId);
  }
  return undefined;
}
