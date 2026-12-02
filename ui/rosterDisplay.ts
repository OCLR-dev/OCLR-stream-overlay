import type { RosterMember, Team } from './model';
import type { Envelope, MatchTeam, RoomPlayer } from './session';

// Match OCLR-website's DraftTierBadge labels and hue selection.
const draftTierHues = [220, 165, 215, 282, 43, 338];
export const tierHue = (tier: number) => draftTierHues[tier] ?? (tier * 137.508) % 360;
export const tierLabel = (tier?: number) => tier === 0 ? 'Captain' : tier == null ? '' : `Tier ${tier}`;
const validUid = (id: number | null | undefined): id is number => Number.isSafeInteger(id) && id! > 0;

// Identity observations are useful in Idle as well as Playing. They are not a
// next-map lineup declaration; never retain old identities over missing frames.
export function observedRoomPlayers(envelope: Envelope | null | undefined, connection: string | undefined): RoomPlayer[] {
  const source = envelope?.live.tosu;
  const room = source?.data?.tourney;
  if (connection !== 'synced' || source?.status !== 'live' || !room || ![1, 2, 3, 4].includes(room.ipcState!)) return [];
  return (room.players || []).filter(player => validUid(player.osuId));
}

export function teamRosterSource(team: MatchTeam | undefined) {
  return team?.registeredRoster?.length ? team.registeredRoster : team?.roster || [];
}

export function rosterMemberPresent(member: Pick<RosterMember, 'osuId'>, observed: RoomPlayer[]) {
  return validUid(member.osuId) && observed.some(player => player.osuId === member.osuId);
}

// Saved lists describe the full squad. Room observations only supply a display
// list when no saved members exist; they never replace or append to that squad.
export function displayRoster(team: Team, members: ReturnType<typeof teamRosterSource>, observed: RoomPlayer[]): RosterMember[] {
  const side = team === 'a' ? 'left' : 'right';
  const seen = new Set<number>();
  const live = members.length ? [] : observed
    .filter(player => player.side === side && validUid(player.osuId))
    .sort((a, b) => (a.ipcId ?? Number.MAX_SAFE_INTEGER) - (b.ipcId ?? Number.MAX_SAFE_INTEGER))
    .filter(player => {
      if (seen.has(player.osuId!)) return false;
      seen.add(player.osuId!);
      return true;
    });
  const list = members.length ? members : live;
  return list.map((member, index) => ({
    team, id: members.length ? `${team}-full-${index + 1}` : `${team}-live-${member.osuId}`, slot: index + 1,
    role: '', syntheticEx: false, placeholder: false,
    name: member.name?.trim() || (member.osuId != null ? String(member.osuId) : '未知'),
    osuId: member.osuId ?? null,
    tier: members.length ? members[index]?.tier : undefined,
    present: rosterMemberPresent(member, observed),
  }));
}

// IPC IDs, not array order or the number of occupied clients, identify capture
// slots. EX hides the last slot on each side but keeps the regular right offset.
export function playingRoster(team: Team, regularCount: number, count: number, observed: RoomPlayer[], members: ReturnType<typeof teamRosterSource>): RosterMember[] {
  const side = team === 'a' ? 'left' : 'right';
  const offset = team === 'a' ? 0 : regularCount;
  return Array.from({ length: count }, (_, index) => {
    const candidates = observed.filter(player => player.ipcId === offset + index);
    const player = candidates.length === 1 && candidates[0]?.side === side ? candidates[0] : undefined;
    const member = player && members.find(member => member.osuId === player.osuId);
    return {
      team, id: `${team}-${index + 1}`, slot: index + 1, role: '', syntheticEx: false,
      osuId: player?.osuId ?? null,
      name: player ? player.name?.trim() || member?.name?.trim() || String(player.osuId) : null,
      tier: member?.tier,
      present: !!player,
    };
  });
}
