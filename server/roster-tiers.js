export function validRosterTier(tier) {
  return Number.isInteger(tier) && tier >= 0 && tier <= 100;
}

export function normalizePublishedRoster(members) {
  if (!Array.isArray(members)) return [];
  const roster = [];
  for (const member of members) {
    const rawName = typeof member?.username === 'string' ? member.username : typeof member?.name === 'string' ? member.name : '';
    const name = rawName.trim();
    if (!name || name.length > 80) continue;
    const osuId = Number.isSafeInteger(member?.osuId) && member.osuId > 0 ? member.osuId : null;
    roster.push({ name, osuId, ...(validRosterTier(member.tier) ? { tier: member.tier } : {}) });
    if (roster.length >= 20) break;
  }
  return roster;
}

export function indexEditionPlayers(players, edition) {
  return new Map((Array.isArray(players) ? players : [])
    .filter(player => player?.editionSlug === edition && Number.isSafeInteger(player?.osuId) && player.osuId > 0)
    .map(player => [player.osuId, player]));
}

export function projectPublishedRoster(team, playersById) {
  if (!Array.isArray(team.members)) return [];
  return normalizePublishedRoster(team.members.map(member => {
    const osuId = member?.osuId;
    const player = playersById.get(osuId);
    const tier = Number.isSafeInteger(osuId) && osuId > 0 && osuId === team.captainId ? 0
      : player?.team?.id === team.id && player?.role === 'player' && player.tier > 0 ? player.tier : undefined;
    return { ...member, tier };
  }));
}
