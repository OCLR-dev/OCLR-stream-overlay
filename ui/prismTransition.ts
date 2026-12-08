import type { Scene } from './model';

export type PrismDirection = 'to-playing' | 'to-mappool';

export const PRISM_TIMING = {
  closeMs: 690,
  holdEnterMs: 1000,
  holdLeaveMs: 400,
  openMs: 690,
  doorTravelPx: 1120,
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
  displayedScene: 'mappool' | 'playing';
  leftX: number;
  rightX: number;
  beamOpacity: number;
  beamScaleX: number;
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
const easeOutQuart = (t: number) => 1 - (1 - t) ** 4;
const easeOutBack = (t: number) => {
  const c1 = 1.35;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
};

export function prismDirection(from: Scene, to: Scene): PrismDirection | null {
  if (from === 'mappool' && to === 'playing') return 'to-playing';
  if (from === 'playing' && to === 'mappool') return 'to-mappool';
  return null;
}

export function prismPhases(direction: PrismDirection): PrismPhases {
  const holdMs = direction === 'to-playing' ? PRISM_TIMING.holdEnterMs : PRISM_TIMING.holdLeaveMs;
  const totalMs = PRISM_TIMING.closeMs + holdMs + PRISM_TIMING.openMs;
  const closeEnd = PRISM_TIMING.closeMs / totalMs;
  const holdEnd = (PRISM_TIMING.closeMs + holdMs) / totalMs;
  return { totalMs, holdMs, closeEnd, holdEnd, swapAt: (closeEnd + holdEnd) * 0.5 };
}

export function evaluatePrismFrame(direction: PrismDirection, rawProgress: number): PrismFrame {
  const t = clamp(rawProgress);
  const ph = prismPhases(direction);
  const toPlaying = direction === 'to-playing';
  const swapped = t >= ph.swapAt;
  const displayedScene: 'mappool' | 'playing' = toPlaying
    ? (swapped ? 'playing' : 'mappool')
    : (swapped ? 'mappool' : 'playing');

  const closeP = easeInOutCubic(seg(t, 0, ph.closeEnd));
  const openP = easeInOutCubic(seg(t, ph.holdEnd, 1));
  const travel = PRISM_TIMING.doorTravelPx;

  const leftX = t < ph.closeEnd
    ? lerp(-travel, 0, closeP)
    : t < ph.holdEnd
      ? 0
      : lerp(0, -travel, openP);
  const rightX = t < ph.closeEnd
    ? lerp(travel, 0, closeP)
    : t < ph.holdEnd
      ? 0
      : lerp(0, travel, openP);

  const beamP = seg(t, ph.closeEnd - 0.05, ph.closeEnd + 0.14);
  const beamEnv = Math.sin(beamP * Math.PI);
  const beamOpacity = (toPlaying ? 0.92 : 0.42) * beamEnv;
  const beamScaleX = lerp(0.08, 1, easeOutQuart(beamP));

  if (toPlaying) {
    const holdIn = seg(t, ph.closeEnd - 0.04, ph.closeEnd + 0.08);
    const holdDrift = seg(t, ph.closeEnd, ph.holdEnd);
    const holdOut = seg(t, ph.holdEnd - 0.05, ph.holdEnd + 0.06);
    const enterOpacity = clamp(easeOutCubic(holdIn)) * (1 - easeInCubic(holdOut));
    const enterScale = lerp(0.86, 0.985, easeOutBack(holdIn))
      * lerp(1, 1.03, holdDrift)
      * lerp(1, 1.08, easeInCubic(holdOut));

    const rosterProgress = easeInOutCubic(1 - seg(t, 0, ph.closeEnd * 0.92));
    const mapCardProgress = easeInOutCubic(seg(t, ph.holdEnd + (1 - ph.holdEnd) * 0.06, 1));
    const scoreBarProgress = easeInOutCubic(seg(t, ph.holdEnd, 1));
    const mappoolHeadProgress = easeInOutCubic(1 - seg(t, 0, ph.closeEnd * 0.85));

    return {
      progress: t, swapped, displayedScene, leftX, rightX,
      beamOpacity, beamScaleX,
      enterOpacity, enterScale,
      returnOpacity: 0, returnScale: 1,
      rosterProgress, mapCardProgress, scoreBarProgress, mappoolHeadProgress,
    };
  }

  const retIn = seg(t, ph.closeEnd - 0.04, ph.closeEnd + 0.08);
  const retOut = seg(t, ph.holdEnd - 0.04, ph.holdEnd + 0.06);
  const returnOpacity = easeOutCubic(retIn) * (1 - easeInCubic(retOut)) * 0.92;
  const returnScale = lerp(0.84, 1, easeOutCubic(retIn));

  const mapCardProgress = easeInOutCubic(1 - seg(t, 0, ph.closeEnd * 0.92));
  const rosterProgress = easeInOutCubic(seg(t, ph.holdEnd + (1 - ph.holdEnd) * 0.06, 1));
  const scoreBarProgress = easeInOutCubic(1 - seg(t, 0, ph.closeEnd));
  const mappoolHeadProgress = easeInOutCubic(seg(t, ph.holdEnd + (1 - ph.holdEnd) * 0.12, 1));

  return {
    progress: t, swapped, displayedScene, leftX, rightX,
    beamOpacity, beamScaleX,
    enterOpacity: 0, enterScale: 1,
    returnOpacity, returnScale,
    rosterProgress, mapCardProgress, scoreBarProgress, mappoolHeadProgress,
  };
}

export type PrismTransitionDecision =
  | { action: 'start'; direction: PrismDirection; initialProgress: number }
  | { action: 'cancel' }
  | { action: 'noop' };

// Compute the exact progress in `nextDirection` where the prism doors sit at
// the same horizontal position as `currentFrame`, preventing any jump or flash
// when reversing mid-transition.
export function prismReversalProgress(
  nextDirection: PrismDirection,
  currentFrame: Pick<PrismFrame, 'leftX' | 'swapped'>,
): number {
  const nextPhases = prismPhases(nextDirection);
  const openness = clamp(Math.abs(currentFrame.leftX) / PRISM_TIMING.doorTravelPx);
  if (!currentFrame.swapped) {
    // Still showing the target scene underneath: open smoothly back out from
    // the exact current door position without swapping scenes.
    return nextPhases.holdEnd + inverseEaseInOutCubic(openness) * (1 - nextPhases.holdEnd);
  }
  // Already swapped to the opposite scene: resume closing from the exact
  // current door position (or stay 100% closed at closeEnd when openness === 0).
  return inverseEaseInOutCubic(1 - openness) * nextPhases.closeEnd;
}

// Decide how a live target-scene change interacts with an idle or in-flight
// transition. Never queues transitions and never plays during silent baselines
// or reduced-motion mode.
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

// While a prism transition obscures the mappool, freeze the Ban/Pick emphasis
// baseline so any new confirmation received mid-transition plays cleanly once
// the mappool finishes uncovering.
export function resolveMapConfirmEmphasis(
  live: MapConfirmMark,
  baseline: MapConfirmMark | undefined,
  obscured: boolean,
): { value: MapConfirmMark; when: boolean } {
  const effective = obscured && baseline ? baseline : live;
  const status = effective[0];
  return { value: effective, when: status === 'banned' || status === 'picked' };
}
