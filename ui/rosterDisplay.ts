import type { RosterMember, Team } from './model';
import type { Envelope, MatchTeam, RoomPlayer } from './session';

export const tierLabel = (tier?: number) => tier === 0 ? 'Captain' : tier == null ? '' : `T${tier}`;
export const tierTone = (tier?: number) => tier === 0 ? 'captain' : tier === 1 ? 'gold' : tier === 2 ? 'silver' : tier === 3 ? 'bronze' : 'default';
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
