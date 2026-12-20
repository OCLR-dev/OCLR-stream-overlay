import type { Team } from './model';
import type { Session } from './session';

export function displaySlotLabel(
  entry: { mod?: string | null; label?: string | null } | null | undefined,
  pool?: ReadonlyArray<{ mod?: string | null }> | null,
): string {
  const raw = entry?.label?.trim() || '';
  if (entry?.mod === 'TB' && /^TB1$/i.test(raw)) {
    const tbCount = pool ? pool.filter(item => item.mod === 'TB').length : 1;
    if (tbCount <= 1) return 'TB';
  }
  return raw;
}

export function customWaitingPoolRule(session: Pick<Session, 'match' | 'pool' | 'bpCursor'>) {
  const { match, bpCursor, pool } = session;
  const singleBan = match.bpPreset === 'single-ban-alternate' && bpCursor?.mode !== 'manual';
  const hasTiebreaker = (match.bestOf ?? 0) > 1 && pool.filter(entry => entry.mod === 'TB').length === 1;
  return [singleBan ? '每队 1 Ban' : '', hasTiebreaker ? '决胜图 TB' : ''].filter(Boolean).join(' · ');
}

type PoolStateSession = Pick<Session, 'pool' | 'bans' | 'picks' | 'activePick' | 'mapResults'>;

export interface PoolDisplayState {
  status: 'open' | 'banned' | 'picked' | 'used';
  team: Team | null;
}

// Derive mappool card state directly from Schema v3 flat sources:
// bans, activePick, mapResults and picks. TB never shows a team Ban or Pick owner.
export function poolDisplay(s: PoolStateSession, entryId: string): PoolDisplayState {
  const isTb = s.pool?.find(entry => entry.id === entryId)?.mod === 'TB';
  const banning = (['a', 'b'] as const).find(team => s.bans[team].includes(entryId));
  if (banning && !isTb) return { status: 'banned', team: banning };
  if (s.activePick?.entryId === entryId) {
    return { status: 'picked', team: isTb ? null : s.activePick.team };
  }
  const result = [...(s.mapResults || [])].reverse().find(item => item.entryId === entryId);
  const pick = s.picks?.[entryId] || null;
  if (result) {
    return { status: 'used', team: isTb ? null : pick?.team ?? result.pickedBy ?? null };
  }
  if (pick && !isTb) {
    return { status: 'picked', team: pick.team };
  }
  return { status: 'open', team: null };
}

// An active pick (including a replayed map) hides any prior result until re-recorded.
export function poolWinner(s: Pick<Session, 'activePick' | 'mapResults'>, entryId: string): Team | null {
  if (s.activePick?.entryId === entryId) return null;
  for (let i = (s.mapResults || []).length - 1; i >= 0; i--) {
    const result = s.mapResults[i]!;
    if (result.entryId === entryId) return result.winner ?? null;
  }
  return null;
}
