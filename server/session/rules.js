import { validBestOf } from './custom-rules.js';

const SIDES = ['a', 'b'];
const side = value => SIDES.includes(value);
const other = team => (team === 'a' ? 'b' : 'a');

export const MAX_BAN_COUNT = 4;

export const banCountOf = s => (
  s.match?.custom && Number.isSafeInteger(s.match.banCount) && s.match.banCount >= 0 && s.match.banCount <= MAX_BAN_COUNT
    ? s.match.banCount
    : 2
);

export const allowSameModBanOf = s => (s.match?.custom ? s.match.allowSameModBan !== false : false);

export const fmEzMultiplierOf = s => {
  if (!s.match?.custom) return 1.5;
  if (s.match.ldcS2?.enabled) return 1;
  const value = s.match.fmEzMultiplier;
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 3 ? value : 1;
};

export const exEnabledOf = s => (
  s.match?.custom
    ? !s.match.ldcS2?.enabled && s.match.exEnabled === true && Number.parseInt(s.match.mode, 10) >= 2
    : s.match?.stage !== 'exhibition'
);

export const seriesOf = s => ({ a: s.series?.a ?? 0, b: s.series?.b ?? 0 });

export const exhibitionOf = s => (s.match?.stage === 'exhibition' ? s.match.exhibition : null);

export const fixedSeries = s => {
  const series = exhibitionOf(s)?.series;
  return series?.type === 'fixed_maps' ? series : null;
};

export const targetOf = s => {
  if (s.match?.custom) return validBestOf(s.match.bestOf) ? (s.match.bestOf + 1) / 2 : null;
  const exhibition = exhibitionOf(s);
  if (!exhibition) return s.match?.stage === 'final' ? 7 : 6;
  return exhibition.series?.wins ?? exhibition.series?.count ?? 99;
};

export const drawnMapsOf = s => (s.mapResults || []).filter(result => result.winner === null).length;

export const mapsPlayedOf = (s, score = seriesOf(s)) => score.a + score.b + drawnMapsOf(s);

export const isRaceToTarget = s => {
  const exhibition = exhibitionOf(s);
  if (!exhibition) return true;
  return exhibition.series?.type === 'first_to';
};

export function clampSeries(s, desired, changedSide = null) {
  const target = targetOf(s) ?? 0;
  const fixed = fixedSeries(s);
  const drawn = drawnMapsOf(s);
  let a = Math.max(0, Math.min(target, desired.a));
  let b = Math.max(0, Math.min(target, desired.b));
  if (fixed) {
    const budget = Math.max(0, fixed.count - drawn);
    if (a + b > budget) {
      if (changedSide === 'a') {
        a = Math.max(0, budget - b);
      } else if (changedSide === 'b') {
        b = Math.max(0, budget - a);
      } else {
        a = Math.min(a, budget);
        b = Math.min(b, budget - a);
      }
    }
  } else if (isRaceToTarget(s) && a === target && b === target) {
    const maxLoser = Math.max(0, target - 1);
    if (changedSide === 'a') {
      a = maxLoser;
    } else if (changedSide === 'b') {
      b = maxLoser;
    } else {
      a = maxLoser;
      b = maxLoser;
    }
  }
  return { a, b };
}

export function validSeries(s, score = seriesOf(s)) {
  const target = targetOf(s) ?? 0;
  const fixed = fixedSeries(s);
  const race = isRaceToTarget(s);
  return SIDES.every(team => Number.isSafeInteger(score[team]) && score[team] >= 0 && score[team] <= target) &&
    (!fixed || mapsPlayedOf(s, score) <= fixed.count) &&
    (!race || target === 0 || !SIDES.every(team => score[team] === target));
}

export function seriesComplete(s) {
  if (s.match?.custom && targetOf(s) === null) return false;
  const score = seriesOf(s);
  const fixed = fixedSeries(s);
  if (fixed) return mapsPlayedOf(s, score) >= fixed.count;
  if (exhibitionOf(s) && !exhibitionOf(s).series) return false;
  return SIDES.some(team => score[team] >= targetOf(s));
}

export function canShowWinner(s, team) {
  if (!side(team) || !seriesComplete(s)) return false;
  const score = seriesOf(s);
  const opp = other(team);
  if (fixedSeries(s)) return score[team] > score[opp];
  return score[team] >= targetOf(s) && score[opp] < targetOf(s);
}

export const canShowDraw = s => Boolean(fixedSeries(s)?.allowDraw && seriesComplete(s) && seriesOf(s).a === seriesOf(s).b);

export function exhibitionProgress(s) {
  if (!exhibitionOf(s)) return null;
  const score = seriesOf(s);
  return {
    limit: targetOf(s),
    played: mapsPlayedOf(s, score),
    complete: seriesComplete(s),
    winner: SIDES.find(team => canShowWinner(s, team)) ?? null,
    draw: canShowDraw(s),
  };
}

export function isTiebreakerScore(s) {
  if (exhibitionOf(s)) return false;
  const target = targetOf(s);
  if (!target || target <= 1) return false;
  const score = seriesOf(s);
  const deciding = target - 1;
  return score.a === deciding && score.b === deciding;
}

const pair = (first, ordinal) => [
  { kind: 'pick', team: first, slot: null, ordinal },
  { kind: 'pick', team: other(first), slot: null, ordinal },
];

const regular = {
  type: 'oclr',
  version: 1,
  ex: true,
  resultEligible: (s, facts) => facts.complete && facts.counts.left > 0 && facts.counts.right > 0,
  rollReady: roll => side(roll.banFirst) && side(roll.pickFirst),
  opening: ({ banFirst, pickFirst }) => [
    { kind: 'ban', team: banFirst, slot: 0 },
    { kind: 'ban', team: other(banFirst), slot: 0 },
    { kind: 'pick', team: pickFirst, slot: null, ordinal: 1 },
    { kind: 'pick', team: other(pickFirst), slot: null, ordinal: 1 },
    { kind: 'ban', team: banFirst, slot: 1 },
    { kind: 'ban', team: other(banFirst), slot: 1 },
  ],
  replenish: pair,
};

const exhibition = {
  type: 'oclr-exhibition',
  version: 1,
  ex: false,
  resultEligible: (s, facts) => s.match.exhibition.autoResults && facts.complete &&
    ['left', 'right'].every(sideKey => facts.counts[sideKey] === Number.parseInt(s.match.mode, 10)),
  rollReady: roll => side(roll.pickFirst),
  opening: ({ pickFirst }) => [
    { kind: 'pick', team: pickFirst, slot: null, ordinal: 1 },
    { kind: 'pick', team: other(pickFirst), slot: null, ordinal: 1 },
  ],
  replenish: pair,
};

const custom = { ...regular, type: 'custom', rollReady: () => false };

export const rulesOf = s => (s.match?.custom ? { ...custom, ex: exEnabledOf(s) } : s.match?.stage === 'exhibition' ? exhibition : regular);

export const automaticResultEligible = (state, facts) => rulesOf(state).resultEligible(state, facts);
