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

export interface PoolModGroup<T> {
  mod: string;
  entries: T[];
}

export interface PackedPoolColumn<T> {
  groups: PoolModGroup<T>[];
  count: number;
}

function partitionGroups<T>(groups: readonly PoolModGroup<T>[], cols: number): PackedPoolColumn<T>[] {
  const n = groups.length;
  const k = Math.max(1, Math.min(cols, n));
  const total = groups.reduce((sum, g) => sum + g.entries.length, 0);
  const ideal = total / k;

  // Exact contiguous DP over small k (typically <= 6 Mod groups):
  // primary objective = minimize max column height; tie-break = minimize variance from ideal.
  type Best = { max: number; variance: number; splits: number[] };
  const memo = new Map<string, Best>();

  const solve = (start: number, remaining: number): Best => {
    const key = `${start}:${remaining}`;
    const cached = memo.get(key);
    if (cached) return cached;

    if (remaining === 1) {
      let sum = 0;
      for (let i = start; i < n; i++) sum += groups[i]!.entries.length;
      const res: Best = { max: sum, variance: (sum - ideal) ** 2, splits: [n] };
      memo.set(key, res);
      return res;
    }

    let best: Best | null = null;
    let sum = 0;
    for (let end = start + 1; end <= n - remaining + 1; end++) {
      sum += groups[end - 1]!.entries.length;
      const rest = solve(end, remaining - 1);
      const max = Math.max(sum, rest.max);
      const variance = (sum - ideal) ** 2 + rest.variance;
      if (!best || max < best.max || (max === best.max && variance < best.variance - 1e-9)) {
        best = { max, variance, splits: [end, ...rest.splits] };
      }
    }
    memo.set(key, best!);
    return best!;
  };

  const { splits } = solve(0, k);
  const columns: PackedPoolColumn<T>[] = [];
  let cursor = 0;
  for (const end of splits) {
    const slice = groups.slice(cursor, end);
    columns.push({
      groups: slice,
      count: slice.reduce((sum, g) => sum + g.entries.length, 0),
    });
    cursor = end;
  }
  return columns;
}

// Pack ordered Mod groups into balanced bento columns (e.g. NM(6) | HD(3)+HR(3) | DT(4)+FM(2))
// without splitting a Mod across columns, expanding to 4 columns only when 3 would exceed the height budget.
export function packPoolColumns<T>(groups: readonly PoolModGroup<T>[]): PackedPoolColumn<T>[] {
  if (!groups.length) return [];
  if (groups.length <= 3) return partitionGroups(groups, groups.length);
  const maxSingle = Math.max(...groups.map(g => g.entries.length), 1);
  const three = partitionGroups(groups, 3);
  const maxThree = Math.max(...three.map(c => c.count));
  if (maxThree <= Math.max(6, maxSingle) || groups.length < 4) return three;
  const four = partitionGroups(groups, 4);
  const maxFour = Math.max(...four.map(c => c.count));
  return maxFour < maxThree ? four : three;
}
