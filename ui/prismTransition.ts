import type { Scene } from './model';

export type PrismDirection = 'to-playing' | 'to-mappool' | 'roll-to-mappool';

export const PRISM_TIMING = {
  closeMs: 650,
  holdEnterMs: 3500,
  holdLeaveMs: 3500,
  openMs: 650,
  rollCloseMs: 480,
  rollHoldMs: 1400,
  rollOpenMs: 480,
  doorTravelPx: 1120,
  blindCount: 6,
  blindTravelPx: 760,
  rollBlindTravelPx: 856,
  blindStaggerSpan: 0.24,
} as const;

export interface PrismPhases {
  totalMs: number;
  holdMs: number;
  closeEnd: number;
  holdEnd: number;
  swapAt: number;
}

export interface PrismFrame {
  progress: number;
  swapped: boolean;
  displayedScene: 'mappool' | 'playing' | 'roll';
  leftX: number;
  blindYs: number[];
  holdProgress: number;
  approachScale: number;
  enterOpacity: number;
  enterScale: number;
  returnOpacity: number;
  returnScale: number;
  rosterProgress: number;
  mapCardProgress: number;
  scoreBarProgress: number;
  mappoolHeadProgress: number;
}

const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const seg = (t: number, start: number, end: number) => (end <= start ? (t >= end ? 1 : 0) : clamp((t - start) / (end - start)));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
const easeInCubic = (t: number) => t ** 3;
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
export function inverseEaseInOutCubic(value: number): number {
  const y = clamp(value);
  return y < 0.5 ? Math.cbrt(y / 4) : 1 - Math.cbrt((1 - y) / 4);
}

export function prismDirection(from: Scene, to: Scene): PrismDirection | null {
  if (from === 'mappool' && to === 'playing') return 'to-playing';
  if (from === 'playing' && to === 'mappool') return 'to-mappool';
  if (from === 'roll' && to === 'mappool') return 'roll-to-mappool';
  return null;
}

export function prismPhases(direction: PrismDirection): PrismPhases {
  if (direction === 'roll-to-mappool') {
    const closeMs = PRISM_TIMING.rollCloseMs;
    const holdMs = PRISM_TIMING.rollHoldMs;
    const openMs = PRISM_TIMING.rollOpenMs;
    const totalMs = closeMs + holdMs + openMs;
    const closeEnd = closeMs / totalMs;
    const holdEnd = (closeMs + holdMs) / totalMs;
    return { totalMs, holdMs, closeEnd, holdEnd, swapAt: (closeEnd + holdEnd) * 0.5 };
  }
  const holdMs = direction === 'to-playing' ? PRISM_TIMING.holdEnterMs : PRISM_TIMING.holdLeaveMs;
  const totalMs = PRISM_TIMING.closeMs + holdMs + PRISM_TIMING.openMs;
  const closeEnd = PRISM_TIMING.closeMs / totalMs;
  const holdEnd = (PRISM_TIMING.closeMs + holdMs) / totalMs;
  return { totalMs, holdMs, closeEnd, holdEnd, swapAt: (closeEnd + holdEnd) * 0.5 };
}

function evaluateBlinds(t: number, ph: PrismPhases, travel: number): number[] {
  const count = PRISM_TIMING.blindCount;
  const span = PRISM_TIMING.blindStaggerSpan;
  const width = 1 - span;

  if (t < ph.closeEnd) {
    const closeU = seg(t, 0, ph.closeEnd);
    return Array.from({ length: count }, (_, i) => {
      const start = (i / (count - 1)) * span;
      const p = easeInOutCubic(seg(closeU, start, start + width));
      return lerp(-travel, 0, p);
    });
  }
  if (t < ph.holdEnd) {
    return Array.from({ length: count }, () => 0);
  }
  // Open in reverse column order so mid-flight reversal at openU = 1 - closeU
  // matches every single blind's exact Y displacement with zero jump.
  const openU = seg(t, ph.holdEnd, 1);
  return Array.from({ length: count }, (_, i) => {
    const rev = count - 1 - i;
    const start = (rev / (count - 1)) * span;
    const p = easeInOutCubic(seg(openU, start, start + width));
    return lerp(0, -travel, p);
  });
}

export function evaluatePrismFrame(direction: PrismDirection, rawProgress: number): PrismFrame {
  const t = clamp(rawProgress);
  const ph = prismPhases(direction);
  const toPlaying = direction === 'to-playing';
  const fromRoll = direction === 'roll-to-mappool';
  const swapped = t >= ph.swapAt;
  const displayedScene: 'mappool' | 'playing' | 'roll' = toPlaying
    ? (swapped ? 'playing' : 'mappool')
    : fromRoll
      ? (swapped ? 'mappool' : 'roll')
      : (swapped ? 'mappool' : 'playing');

  const closeP = easeInOutCubic(seg(t, 0, ph.closeEnd));
  const openP = easeInOutCubic(seg(t, ph.holdEnd, 1));
  const travel = PRISM_TIMING.doorTravelPx;

  const leftX = t < ph.closeEnd
    ? lerp(-travel, 0, closeP)
    : t < ph.holdEnd
      ? 0
      : lerp(0, -travel, openP);

  const blindTravel = fromRoll ? PRISM_TIMING.rollBlindTravelPx : PRISM_TIMING.blindTravelPx;
  const blindYs = evaluateBlinds(t, ph, blindTravel);
  const holdProgress = seg(t, ph.closeEnd, ph.holdEnd);
  const approachScale = lerp(1.34, 0.96, easeOutCubic(holdProgress));

  // Smooth callout fade-in after blinds close and fade-out before blinds lift.
  const calloutIn = seg(t, ph.closeEnd - 0.015, ph.closeEnd + 0.055);
  const calloutOut = seg(t, ph.holdEnd - 0.05, ph.holdEnd + 0.015);
  const calloutEnv = clamp(easeOutCubic(calloutIn)) * (1 - easeInCubic(calloutOut));

  if (fromRoll) {
    const returnOpacity = calloutEnv;
    const returnScale = lerp(0.96, 1, easeOutCubic(calloutIn)) * lerp(1, 0.985, easeInCubic(calloutOut));
    const mappoolHeadProgress = easeInOutCubic(seg(t, ph.holdEnd + (1 - ph.holdEnd) * 0.1, 1));
    return {
      progress: t, swapped, displayedScene, leftX, blindYs,
      holdProgress, approachScale,
      enterOpacity: 0, enterScale: 1,
      returnOpacity, returnScale,
      rosterProgress: 1,
      mapCardProgress: 0,
      scoreBarProgress: 0,
      mappoolHeadProgress,
    };
  }

  if (toPlaying) {
    const enterOpacity = calloutEnv;
    const enterScale = lerp(0.96, 1, easeOutCubic(calloutIn)) * lerp(1, 0.985, easeInCubic(calloutOut));

    const rosterProgress = easeInOutCubic(1 - seg(t, 0, ph.closeEnd * 0.92));
    const mapCardProgress = easeInOutCubic(seg(t, ph.holdEnd + (1 - ph.holdEnd) * 0.06, 1));
    const scoreBarProgress = easeInOutCubic(seg(t, ph.holdEnd, 1));
    const mappoolHeadProgress = easeInOutCubic(1 - seg(t, 0, ph.closeEnd * 0.85));

    return {
      progress: t, swapped, displayedScene, leftX, blindYs,
      holdProgress, approachScale,
      enterOpacity, enterScale,
      returnOpacity: 0, returnScale: 1,
      rosterProgress, mapCardProgress, scoreBarProgress, mappoolHeadProgress,
    };
  }

  const returnOpacity = calloutEnv;
  const returnScale = lerp(0.96, 1, easeOutCubic(calloutIn)) * lerp(1, 0.985, easeInCubic(calloutOut));

  const mapCardProgress = easeInOutCubic(1 - seg(t, 0, ph.closeEnd * 0.92));
  const rosterProgress = easeInOutCubic(seg(t, ph.holdEnd + (1 - ph.holdEnd) * 0.06, 1));
  const scoreBarProgress = easeInOutCubic(1 - seg(t, 0, ph.closeEnd));
  const mappoolHeadProgress = easeInOutCubic(seg(t, ph.holdEnd + (1 - ph.holdEnd) * 0.12, 1));

  return {
    progress: t, swapped, displayedScene, leftX, blindYs,
    holdProgress, approachScale,
    enterOpacity: 0, enterScale: 1,
    returnOpacity, returnScale,
    rosterProgress, mapCardProgress, scoreBarProgress, mappoolHeadProgress,
  };
}

export type PrismTransitionDecision =
  | { action: 'start'; direction: PrismDirection; initialProgress: number }
  | { action: 'cancel' }
  | { action: 'noop' };

// Compute the exact progress in `nextDirection` where both leftX AND all
// 6 staggered blindYs sit at the exact same positions as `currentFrame`.
export function prismReversalProgress(
  nextDirection: PrismDirection,
  currentFrame: Pick<PrismFrame, 'leftX' | 'swapped'>,
): number {
  const nextPhases = prismPhases(nextDirection);
  const openness = clamp(Math.abs(currentFrame.leftX) / PRISM_TIMING.doorTravelPx);
  if (!currentFrame.swapped) {
    return nextPhases.holdEnd + inverseEaseInOutCubic(openness) * (1 - nextPhases.holdEnd);
  }
  return inverseEaseInOutCubic(1 - openness) * nextPhases.closeEnd;
}

export function decidePrismTransition(input: {
  displayedScene: Scene;
  targetScene: Scene;
  active: boolean;
  currentDirection?: PrismDirection;
  currentFrame?: Pick<PrismFrame, 'leftX' | 'swapped'>;
  motionReady: boolean;
  reducedMotion: boolean;
}): PrismTransitionDecision {
  const { displayedScene, targetScene, active, currentDirection, currentFrame, motionReady, reducedMotion } = input;
  if (!motionReady || reducedMotion) return active ? { action: 'cancel' } : { action: 'noop' };

  if (active && currentDirection && currentFrame) {
    const activeTarget: Scene = currentDirection === 'to-playing' ? 'playing' : 'mappool';
    if (targetScene === activeTarget) return { action: 'noop' };
    if (currentDirection === 'roll-to-mappool') return { action: 'cancel' };
    if (targetScene === 'mappool' || targetScene === 'playing') {
      const nextDirection: PrismDirection = targetScene === 'playing' ? 'to-playing' : 'to-mappool';
      const openness = clamp(Math.abs(currentFrame.leftX) / PRISM_TIMING.doorTravelPx);
      if (!currentFrame.swapped && openness >= 0.999) return { action: 'cancel' };
      return {
        action: 'start',
        direction: nextDirection,
        initialProgress: prismReversalProgress(nextDirection, currentFrame),
      };
    }
    return { action: 'cancel' };
  }

  if (displayedScene === targetScene) return active ? { action: 'cancel' } : { action: 'noop' };
  const direction = prismDirection(displayedScene, targetScene);
  if (direction) return { action: 'start', direction, initialProgress: 0 };
  return active ? { action: 'cancel' } : { action: 'noop' };
}

export type MapConfirmMark = readonly [status: string, team: 'a' | 'b' | null];

export function resolveMapConfirmEmphasis(
  live: MapConfirmMark,
  baseline: MapConfirmMark | undefined,
  obscured: boolean,
): { value: MapConfirmMark; when: boolean } {
  const effective = obscured && baseline ? baseline : live;
  const status = effective[0];
  return { value: effective, when: status === 'banned' || status === 'picked' };
}
