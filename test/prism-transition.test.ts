import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PRISM_TIMING,
  decidePrismTransition,
  evaluatePrismFrame,
  inverseEaseInOutCubic,
  prismDirection,
  prismPhases,
  prismReversalProgress,
  resolveMapConfirmEmphasis,
} from '../ui/prismTransition.ts';
import { shouldEmphasize } from '../ui/motion.ts';
import { buildPrismCallout, type PrismCalloutSource } from '../ui/usePrismTransition.ts';

test('prism transition activates for mappool <-> playing and roll -> mappool pairs', () => {
  assert.equal(prismDirection('mappool', 'playing'), 'to-playing');
  assert.equal(prismDirection('playing', 'mappool'), 'to-mappool');
  assert.equal(prismDirection('roll', 'mappool'), 'roll-to-mappool');
  for (const [from, to] of [
    ['waiting', 'roll'], ['mappool', 'roll'], ['playing', 'victory'],
    ['playing', 'pause'], ['pause', 'playing'], ['mappool', 'mappool'],
  ] as const) {
    assert.equal(prismDirection(from, to), null);
  }
});

test('phase timings match 650/3500/650 for Playing <-> Mappool and 480/1400/480 for Roll -> Mappool', () => {
  assert.equal(PRISM_TIMING.closeMs, 650);
  assert.equal(PRISM_TIMING.holdEnterMs, 3500);
  assert.equal(PRISM_TIMING.holdLeaveMs, 3500);
  assert.equal(PRISM_TIMING.openMs, 650);
  assert.equal(PRISM_TIMING.rollCloseMs, 480);
  assert.equal(PRISM_TIMING.rollHoldMs, 1400);
  assert.equal(PRISM_TIMING.rollOpenMs, 480);
  assert.equal(PRISM_TIMING.blindCount, 6);

  const enter = prismPhases('to-playing');
  assert.equal(enter.totalMs, 4800);
  assert.ok(enter.closeEnd < enter.swapAt && enter.swapAt < enter.holdEnd);

  const leave = prismPhases('to-mappool');
  assert.equal(leave.totalMs, 4800);
  assert.ok(leave.closeEnd < leave.swapAt && leave.swapAt < leave.holdEnd);

  const rollOpen = prismPhases('roll-to-mappool');
  assert.equal(rollOpen.totalMs, 2360);
  assert.ok(rollOpen.closeEnd < rollOpen.swapAt && rollOpen.swapAt < rollOpen.holdEnd);
});

test('Roll -> Mappool sweeps 6 extended blinds over y=76..912, keeps RosterFooter steady, and cancels cleanly if interrupted', () => {
  const ph = prismPhases('roll-to-mappool');
  const start = evaluatePrismFrame('roll-to-mappool', 0);
  assert.equal(start.displayedScene, 'roll');
  assert.ok(start.blindYs.every(y => y === -PRISM_TIMING.rollBlindTravelPx));
  assert.equal(start.rosterProgress, 1);
  assert.equal(start.mappoolHeadProgress, 0);

  const midHold = evaluatePrismFrame('roll-to-mappool', ph.swapAt);
  assert.equal(midHold.displayedScene, 'mappool');
  assert.ok(midHold.blindYs.every(y => y === 0));
  assert.ok(midHold.returnOpacity > 0.9);
  assert.equal(midHold.enterOpacity, 0);
  assert.equal(midHold.rosterProgress, 1);

  const end = evaluatePrismFrame('roll-to-mappool', 1);
  assert.equal(end.displayedScene, 'mappool');
  assert.ok(end.blindYs.every(y => y === -PRISM_TIMING.rollBlindTravelPx));
  assert.equal(end.rosterProgress, 1);
  assert.equal(end.mappoolHeadProgress, 1);

  assert.deepEqual(decidePrismTransition({
    displayedScene: 'roll', targetScene: 'mappool', active: false, motionReady: true, reducedMotion: false,
  }), { action: 'start', direction: 'roll-to-mappool', initialProgress: 0 });

  assert.deepEqual(decidePrismTransition({
    displayedScene: 'roll', targetScene: 'mappool', active: true,
    currentDirection: 'roll-to-mappool', currentFrame: midHold, motionReady: true, reducedMotion: false,
  }), { action: 'noop' });

  assert.deepEqual(decidePrismTransition({
    displayedScene: 'mappool', targetScene: 'playing', active: true,
    currentDirection: 'roll-to-mappool', currentFrame: midHold, motionReady: true, reducedMotion: false,
  }), { action: 'cancel' });

  assert.deepEqual(decidePrismTransition({
    displayedScene: 'roll', targetScene: 'roll', active: true,
    currentDirection: 'roll-to-mappool', currentFrame: start, motionReady: true, reducedMotion: false,
  }), { action: 'cancel' });
});

test('Mappool -> Playing cascades 6 paper blinds closed, holds 3.5s, swaps behind cover, and drives footer choreography', () => {
  const ph = prismPhases('to-playing');
  const start = evaluatePrismFrame('to-playing', 0);
  assert.equal(start.displayedScene, 'mappool');
  assert.equal(start.leftX, -PRISM_TIMING.doorTravelPx);
  assert.equal(start.blindYs.length, 6);
  assert.ok(start.blindYs.every(y => y === -PRISM_TIMING.blindTravelPx));
  assert.equal(start.rosterProgress, 1);
  assert.equal(start.mapCardProgress, 0);

  // Mid-close: blinds are staggered (leftmost further down than rightmost).
  const closing = evaluatePrismFrame('to-playing', ph.closeEnd * 0.5);
  assert.ok(closing.blindYs[0]! > closing.blindYs[5]!);
  assert.ok(closing.blindYs[0]! > -PRISM_TIMING.blindTravelPx && closing.blindYs[5]! < 0);

  const beforeSwap = evaluatePrismFrame('to-playing', ph.closeEnd + 0.01);
  assert.equal(beforeSwap.leftX, 0);
  assert.ok(beforeSwap.blindYs.every(y => y === 0));
  assert.equal(beforeSwap.displayedScene, 'mappool');
  assert.equal(beforeSwap.rosterProgress, 0);

  const midHold = evaluatePrismFrame('to-playing', ph.swapAt);
  assert.equal(midHold.leftX, 0);
  assert.ok(midHold.blindYs.every(y => y === 0));
  assert.equal(midHold.swapped, true);
  assert.equal(midHold.displayedScene, 'playing');
  assert.ok(midHold.enterOpacity > 0.9);
  assert.equal(midHold.returnOpacity, 0);
  assert.ok(midHold.holdProgress > 0.45 && midHold.holdProgress < 0.55);

  const opening = evaluatePrismFrame('to-playing', ph.holdEnd + (1 - ph.holdEnd) * 0.5);
  assert.equal(opening.displayedScene, 'playing');
  assert.ok(opening.leftX < 0);
  assert.ok(opening.blindYs.some(y => y < 0));
  assert.ok(opening.mapCardProgress > 0);

  const end = evaluatePrismFrame('to-playing', 1);
  assert.equal(end.displayedScene, 'playing');
  assert.equal(end.leftX, -PRISM_TIMING.doorTravelPx);
  assert.ok(end.blindYs.every(y => y === -PRISM_TIMING.blindTravelPx));
  assert.equal(end.rosterProgress, 0);
  assert.equal(end.mapCardProgress, 1);
  assert.equal(end.scoreBarProgress, 1);
});

test('Playing -> Mappool hides map callout, animates approach ring across 3.5s hold, and reverses footer choreography', () => {
  const ph = prismPhases('to-mappool');
  const start = evaluatePrismFrame('to-mappool', 0);
  assert.equal(start.displayedScene, 'playing');
  assert.equal(start.mapCardProgress, 1);
  assert.equal(start.rosterProgress, 0);

  const holdStart = evaluatePrismFrame('to-mappool', ph.closeEnd + 0.05);
  const midHold = evaluatePrismFrame('to-mappool', ph.swapAt);
  const holdLate = evaluatePrismFrame('to-mappool', ph.holdEnd - 0.05);
  assert.equal(midHold.leftX, 0);
  assert.ok(midHold.blindYs.every(y => y === 0));
  assert.equal(midHold.displayedScene, 'mappool');
  assert.equal(midHold.enterOpacity, 0);
  assert.ok(midHold.returnOpacity > 0.9);
  assert.ok(holdStart.approachScale > midHold.approachScale && midHold.approachScale > holdLate.approachScale);
  assert.equal(midHold.mapCardProgress, 0);

  const opening = evaluatePrismFrame('to-mappool', ph.holdEnd + (1 - ph.holdEnd) * 0.5);
  assert.equal(opening.displayedScene, 'mappool');
  assert.ok(opening.leftX < 0);
  assert.ok(opening.rosterProgress > 0);

  const end = evaluatePrismFrame('to-mappool', 1);
  assert.equal(end.displayedScene, 'mappool');
  assert.equal(end.mapCardProgress, 0);
  assert.equal(end.rosterProgress, 1);
  assert.equal(end.mappoolHeadProgress, 1);
});

test('transition decision respects silent baselines, reduced motion, and exact 6-blind mid-flight reversal continuity', () => {
  assert.deepEqual(decidePrismTransition({
    displayedScene: 'mappool', targetScene: 'playing', active: false, motionReady: false, reducedMotion: false,
  }), { action: 'noop' });
  assert.deepEqual(decidePrismTransition({
    displayedScene: 'mappool', targetScene: 'playing', active: false, motionReady: true, reducedMotion: true,
  }), { action: 'noop' });
  assert.deepEqual(decidePrismTransition({
    displayedScene: 'mappool', targetScene: 'playing', active: false, motionReady: true, reducedMotion: false,
  }), { action: 'start', direction: 'to-playing', initialProgress: 0 });

  const enterPh = prismPhases('to-playing');
  // Reversing mid-close hands off ALL 6 blinds at the exact same Y with zero jump.
  const closingFrame = evaluatePrismFrame('to-playing', enterPh.closeEnd * 0.55);
  const preSwapReverse = decidePrismTransition({
    displayedScene: 'mappool', targetScene: 'mappool', active: true,
    currentDirection: 'to-playing', currentFrame: closingFrame, motionReady: true, reducedMotion: false,
  });
  assert.equal(preSwapReverse.action, 'start');
  if (preSwapReverse.action === 'start') {
    assert.equal(preSwapReverse.direction, 'to-mappool');
    const handoff = evaluatePrismFrame('to-mappool', preSwapReverse.initialProgress);
    assert.equal(handoff.displayedScene, 'mappool');
    assert.ok(Math.abs(handoff.leftX - closingFrame.leftX) < 0.01);
    for (let i = 0; i < 6; i++) {
      assert.ok(Math.abs(handoff.blindYs[i]! - closingFrame.blindYs[i]!) < 0.05, `blind ${i} reversal mismatch`);
    }
  }

  // Reversing during closed hold after swapAt keeps all 6 blinds 100% closed (no flash).
  const closedAfterSwap = evaluatePrismFrame('to-playing', enterPh.swapAt + 0.05);
  assert.equal(closedAfterSwap.displayedScene, 'playing');
  assert.ok(closedAfterSwap.blindYs.every(y => y === 0));
  const holdReverse = decidePrismTransition({
    displayedScene: 'playing', targetScene: 'mappool', active: true,
    currentDirection: 'to-playing', currentFrame: closedAfterSwap, motionReady: true, reducedMotion: false,
  });
  assert.equal(holdReverse.action, 'start');
  if (holdReverse.action === 'start') {
    assert.equal(holdReverse.direction, 'to-mappool');
    const handoff = evaluatePrismFrame('to-mappool', holdReverse.initialProgress);
    assert.equal(handoff.leftX, 0);
    assert.ok(handoff.blindYs.every(y => y === 0));
    assert.equal(handoff.displayedScene, 'playing');
  }

  // Reversing while blinds are opening matches all 6 blinds and score bar with zero jump.
  const openingFrame = evaluatePrismFrame('to-playing', enterPh.holdEnd + (1 - enterPh.holdEnd) * 0.42);
  assert.equal(openingFrame.displayedScene, 'playing');
  const openReverse = decidePrismTransition({
    displayedScene: 'playing', targetScene: 'mappool', active: true,
    currentDirection: 'to-playing', currentFrame: openingFrame, motionReady: true, reducedMotion: false,
  });
  assert.equal(openReverse.action, 'start');
  if (openReverse.action === 'start') {
    assert.equal(openReverse.direction, 'to-mappool');
    const handoff = evaluatePrismFrame('to-mappool', openReverse.initialProgress);
    assert.equal(handoff.displayedScene, 'playing');
    assert.ok(Math.abs(handoff.leftX - openingFrame.leftX) < 0.01);
    assert.ok(Math.abs(handoff.scoreBarProgress - openingFrame.scoreBarProgress) < 0.001);
    for (let i = 0; i < 6; i++) {
      assert.ok(Math.abs(handoff.blindYs[i]! - openingFrame.blindYs[i]!) < 0.05, `opening blind ${i} reversal mismatch`);
    }
  }

  // Switching to an unrelated scene cancels immediately.
  assert.deepEqual(decidePrismTransition({
    displayedScene: 'mappool', targetScene: 'pause', active: true,
    currentDirection: 'to-playing', currentFrame: closingFrame, motionReady: true, reducedMotion: false,
  }), { action: 'cancel' });
});

test('inverseEaseInOutCubic and prismReversalProgress preserve exact symmetry in both directions', () => {
  for (const y of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
    const u = inverseEaseInOutCubic(y);
    const roundTrip = u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2;
    assert.ok(Math.abs(roundTrip - y) < 1e-9);
  }
  const leavePh = prismPhases('to-mappool');
  const leaveOpening = evaluatePrismFrame('to-mappool', leavePh.holdEnd + (1 - leavePh.holdEnd) * 0.35);
  const p = prismReversalProgress('to-playing', leaveOpening);
  const handoff = evaluatePrismFrame('to-playing', p);
  assert.ok(Math.abs(handoff.leftX - leaveOpening.leftX) < 0.01);
  for (let i = 0; i < 6; i++) {
    assert.ok(Math.abs(handoff.blindYs[i]! - leaveOpening.blindYs[i]!) < 0.05);
  }
  assert.equal(handoff.displayedScene, 'mappool');
});

test('Ban/Pick confirmation arriving during Playing -> Mappool is deferred and plays once the pool is uncovered', () => {
  const scope = 'match:synced:1';
  const baseline = ['open', null] as const;
  const picked = ['picked', 'a'] as const;

  const during = resolveMapConfirmEmphasis(picked, baseline, true);
  assert.deepEqual(during.value, baseline);
  const prevBinding = { value: during.value, scope, enabled: true, visible: false, when: during.when, kind: 'confirm' as const };

  const after = resolveMapConfirmEmphasis(picked, baseline, false);
  const nextBinding = { value: after.value, scope, enabled: true, visible: true, when: after.when, kind: 'confirm' as const };
  assert.equal(shouldEmphasize(nextBinding, prevBinding), true);

  const unchangedDuring = resolveMapConfirmEmphasis(picked, picked, true);
  const unchangedAfter = resolveMapConfirmEmphasis(picked, picked, false);
  assert.equal(shouldEmphasize(
    { value: unchangedAfter.value, scope, enabled: true, visible: true, when: unchangedAfter.when, kind: 'confirm' },
    { value: unchangedDuring.value, scope, enabled: true, visible: false, when: unchangedDuring.when, kind: 'confirm' },
  ), false);

  const retractedAfter = resolveMapConfirmEmphasis(baseline, picked, false);
  assert.equal(shouldEmphasize(
    { value: retractedAfter.value, scope, enabled: true, visible: true, when: retractedAfter.when, kind: 'confirm' },
    { value: picked, scope, enabled: true, visible: false, when: true, kind: 'confirm' },
  ), false);
});

test('buildPrismCallout formats Pick, EX, TB, missing map, stats, and strips duplicate difficulty suffix', () => {
  const base: PrismCalloutSource = {
    shared: true,
    warmup: false,
    ex: false,
    exTeam: 'none',
    exLabel: 'EX',
    mod: 'DT1',
    mapType: 'normal',
    mapMod: 'DT',
    names: { a: 'Crimson Pulse', b: 'Azure Drift' },
    pickTeam: 'a',
    currentMap: {
      beatmapId: 123,
      mod: 'DT',
      label: 'DT1',
      title: 'Camellia - Light It Up [Cataclysm]',
      artist: 'Camellia',
      difficulty: 'Cataclysm',
    },
    mapParameters: null,
    parameterMode: 'official',
  };

  const redPick = buildPrismCallout(base, {
    beatmapId: 123,
    source: 'osu-file',
    title: 'Camellia - Light It Up',
    titleUnicode: 'Camellia - Light It Up',
    artist: 'Camellia',
    artistUnicode: 'Camellia',
    difficulty: 'Cataclysm',
    mapper: 'fanzhen0019',
    length: 198000,
    objects: 1200,
    stats: { cs: 4.2, hp: 6, ar: 9.3, od: 8.5, bpm: { min: 157, max: 157 } },
    calculation: { mod: 'DT', stars: 7.42, cs: 4.2, hp: 6, ar: 10.3, od: 9.8, clockRate: 1.5, bpm: { min: 236, max: 236 } },
  });
  assert.equal(redPick.hasMap, true);
  assert.equal(redPick.slot, 'DT1');
  assert.equal(redPick.kicker, 'Crimson Pulse · PICK');
  assert.equal(redPick.title, 'Camellia - Light It Up');
  assert.equal(redPick.subtitle, '[Cataclysm] · ★ 7.42 · 236 BPM');
  assert.deepEqual(redPick.stats, ['★ 7.42', 'CS 4.2', 'AR 10.3', 'OD 9.8', 'BPM 236']);
  assert.equal(redPick.accentTone, 'a');

  const tb = buildPrismCallout({
    ...base,
    pickTeam: null,
    currentMap: { ...base.currentMap!, mod: 'TB', label: 'TB1', title: 'Feelin Sky', difficulty: 'Tiebreaker' },
  });
  assert.equal(tb.accentTone, 'tb');
  assert.equal(tb.kicker, 'TIEBREAKER · 决胜图');

  const ex = buildPrismCallout({ ...base, ex: true, exTeam: 'b' });
  assert.equal(ex.accentTone, 'b');
  assert.equal(ex.kicker, 'Azure Drift · EX PICK');

  const empty = buildPrismCallout({ ...base, currentMap: null });
  assert.equal(empty.hasMap, false);
});

test('Paper & Ink ambient layers fade opacity smoothly and transition stays compositor-only without SVG blur', () => {
  const broadcastCss = readFileSync(new URL('../ui/broadcast.css', import.meta.url), 'utf8');
  const appVue = readFileSync(new URL('../ui/App.vue', import.meta.url), 'utf8');
  const prismVue = readFileSync(new URL('../ui/components/PrismSceneTransition.vue', import.meta.url), 'utf8');
  const prismCss = readFileSync(new URL('../ui/prism-transition.css', import.meta.url), 'utf8');

  // Ambient & mood glow layers stay mounted with smooth opacity transitions.
  assert.match(broadcastCss, /\.broadcast-ambient\s*\{[^}]*transition:\s*opacity\s+\d+ms/);
  assert.match(broadcastCss, /\.ambient-layer\s*\{[^}]*transition:\s*opacity\s+\d+ms/);
  assert.match(broadcastCss, /\.canvas-mood-layer\s*\{[^}]*transition:\s*opacity\s+\d+ms/);
  assert.match(broadcastCss, /\.canvas-mood-layer--lead-left\s*\{[^}]*background:/);
  assert.match(broadcastCss, /\.canvas-mood-layer--lead-right\s*\{[^}]*background:/);

  // Curtain band sits strictly over gallery stage y = 76..816.
  assert.match(prismCss, /\.prism-arena-band\s*\{[^}]*top:\s*76px;[^}]*height:\s*740px;/);
  // Never mutate inherited --prism-* custom properties on .broadcast-canvas every frame.
  assert.doesNotMatch(appVue, /--prism-/);
  // Never rasterize feGaussianBlur filters on curtains.
  assert.doesNotMatch(prismVue, /<feGaussianBlur/);
  // Never animate non-composited background/border color-mix or clip-path on footers.
  assert.doesNotMatch(prismCss, /\.roster-footer[\s\S]*color-mix/);
  assert.doesNotMatch(prismCss, /\.score-stage[\s\S]*clip-path/);

  // Header chase scores & turn cue are synchronized with prism frame progress and reset on exit.
  assert.match(appVue, /\.broadcast-header \.p-chase-scores/);
  assert.match(appVue, /\.broadcast-header \.p-turn-cue/);
  assert.match(appVue, /targets\.headerChaseScores\.style\.opacity\s*=\s*scoreBar/);
  assert.match(appVue, /targets\.headerTurnCue\.style\.opacity\s*=\s*mappoolHead/);
  assert.match(appVue, /targets\.headerChaseScores\.style\.opacity\s*=\s*''/);
  assert.match(appVue, /targets\.headerTurnCue\.style\.opacity\s*=\s*''/);
});
