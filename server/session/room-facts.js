// Adapt normalized tosu scores without applying tournament policy. Agreement
// is source consistency, not proof that all real players have finished.
export function resultFacts(room, runPlayers = null) {
  const counts = {};
  const complete = ['left', 'right'].every(side => {
    const players = room.players.filter(player => player.side === side && player.osuId > 0);
    counts[side] = players.length;
    if (!players.every(player => Number.isSafeInteger(player.score) && player.score >= 0)) return false;
    const sum = players.reduce((acc, player) => acc + player.score, 0);
    if (sum === room.totalScore[side]) return true;
    if (!runPlayers || room.scoreVisible !== true || players.length === 0 ||
        !Number.isSafeInteger(room.totalScore[side]) || sum >= room.totalScore[side]) {
      return false;
    }
    const presentIds = new Set(players.map(player => player.osuId));
    const departed = [...runPlayers.values()].filter(player =>
      player.side === side && !presentIds.has(player.osuId) &&
      Number.isSafeInteger(player.score) && player.score > 0,
    );
    if (!departed.length) return false;
    const departedMinSum = departed.reduce((acc, player) => acc + player.score, 0);
    const delta = room.totalScore[side] - sum;
    if (delta < departedMinSum) return false;
    counts[side] = players.length + departed.length;
    return true;
  });
  return { complete, counts };
}
