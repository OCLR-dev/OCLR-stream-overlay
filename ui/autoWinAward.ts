import type { Team } from './model';
import type { Session } from './session';

export interface AutoWinAward {
  id: string;
  team: Team;
  left: number | null;
  right: number | null;
}

// Only the automatic tosu award gets a banner. Manual wins, retractions,
// manual edits and series adjustments stay silent so the animation never
// celebrates a result the operator typed or a score that was later withdrawn.
export function latestAutoWinAward(session: Pick<Session, 'history' | 'mapResults'> | null): AutoWinAward | null {
  if (!session) return null;
  const structured = [...session.history].reverse().find(item => item.changes?.some(change => change.type === 'ResultConfirmed'));
  if (!structured) return null;
  const change = structured.changes!.find(value => value.type === 'ResultConfirmed')!;
  if (!change.resultId || !change.winner) return null;
  const result = session.mapResults.find(value => value.id === change.resultId);
  if (!result || result.source !== 'tosu' || result.winner !== change.winner) return null;
  return {
    id: structured.id,
    team: change.winner,
    left: change.scores?.left ?? result.finalScore?.a ?? null,
    right: change.scores?.right ?? result.finalScore?.b ?? null,
  };
}

// The banner is a single line. Count code points so wide/CJK names shorten
// predictably instead of leaving the flag cramped at the edge.
export function shortenWinTeamName(name: string | null | undefined, limit = 16): string {
  const trimmed = (name || '').trim();
  const characters = Array.from(trimmed);
  return characters.length > limit ? `${characters.slice(0, limit).join('')}…` : trimmed;
}
