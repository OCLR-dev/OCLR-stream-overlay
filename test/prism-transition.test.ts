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

test('prism transition only activates for mappool <-> playing pairs', () => {
  assert.equal(prismDirection('mappool', 'playing'), 'to-playing');
  assert.equal(prismDirection('playing', 'mappool'), 'to-mappool');
  for (const [from, to] of [
    ['waiting', 'roll'], ['roll', 'mappool'], ['playing', 'victory'],
    ['playing', 'pause'], ['pause', 'playing'], ['mappool', 'mappool'],
  ] as const) {
    assert.equal(prismDirection(from, to), null);
  }
});

test('phase timings match 690/1000/690 enter and 690/400/690 return with swap inside full cover', () => {
  assert.equal(PRISM_TIMING.closeMs, 690);
  assert.equal(PRISM_TIMING.holdEnterMs, 1000);
  assert.equal(PRISM_TIMING.holdLeaveMs, 400);
  assert.equal(PRISM_TIMING.openMs, 690);

  const enter = prismPhases('to-playing');
  assert.equal(enter.totalMs, 2380);
  assert.ok(enter.closeEnd < enter.swapAt && enter.swapAt < enter.holdEnd);

  const leave = prismPhases('to-mappool');
  assert.equal(leave.totalMs, 1780);
  assert.ok(leave.closeEnd < leave.swapAt && leave.swapAt < leave.holdEnd);
});

test('Mappool -> Playing swaps behind closed doors, reveals immediately on open, and drives footer choreography', () => {
  const ph = prismPhases('to-playing');
  const start = evaluatePrismFrame('to-playing', 0);
  assert.equal(start.displayedScene, 'mappool');
  assert.equal(start.leftX, -PRISM_TIMING.doorTravelPx);
  assert.equal(start.rightX, PRISM_TIMING.doorTravelPx);
  assert.equal(start.rosterProgress, 1);
  assert.equal(start.mapCardProgress, 0);

  const beforeSwap = evaluatePrismFrame('to-playing', ph.closeEnd + 0.01);
  assert.equal(beforeSwap.leftX, 0);
  assert.equal(beforeSwap.rightX, 0);
  assert.equal(beforeSwap.displayedScene, 'mappool');
  assert.equal(beforeSwap.rosterProgress, 0);

  const midHold = evaluatePrismFrame('to-playing', ph.swapAt);
  assert.equal(midHold.leftX, 0);
  assert.equal(midHold.rightX, 0);
  assert.equal(midHold.swapped, true);
  assert.equal(midHold.displayedScene, 'playing');
  assert.ok(midHold.enterOpacity > 0.9);
  assert.equal(midHold.returnOpacity, 0);

  // Opening frame already has Playing active so live windows appear as doors part.
  const opening = evaluatePrismFrame('to-playing', ph.holdEnd + 0.08);
  assert.equal(opening.displayedScene, 'playing');
  assert.ok(opening.leftX < 0 && opening.rightX > 0);
  assert.ok(opening.mapCardProgress > 0);

  const end = evaluatePrismFrame('to-playing', 1);
  assert.equal(end.displayedScene, 'playing');
  assert.equal(end.leftX, -PRISM_TIMING.doorTravelPx);
  assert.equal(end.rightX, PRISM_TIMING.doorTravelPx);
  assert.equal(end.rosterProgress, 0);
  assert.equal(end.mapCardProgress, 1);
  assert.equal(end.scoreBarProgress, 1);
});

test('Playing -> Mappool hides map callout, shows minimal brand return, and reverses footer choreography', () => {
  const ph = prismPhases('to-mappool');
  const start = evaluatePrismFrame('to-mappool', 0);
  assert.equal(start.displayedScene, 'playing');
  assert.equal(start.mapCardProgress, 1);
  assert.equal(start.rosterProgress, 0);

  const midHold = evaluatePrismFrame('to-mappool', ph.swapAt);
  assert.equal(midHold.leftX, 0);
  assert.equal(midHold.rightX, 0);
  assert.equal(midHold.displayedScene, 'mappool');
  assert.equal(midHold.enterOpacity, 0);
  assert.ok(midHold.returnOpacity > 0.7);
  assert.equal(midHold.mapCardProgress, 0);

  const opening = evaluatePrismFrame('to-mappool', ph.holdEnd + 0.12);
  assert.equal(opening.displayedScene, 'mappool');
  assert.ok(opening.leftX < 0 && opening.rightX > 0);
  assert.ok(opening.rosterProgress > 0);

  const end = evaluatePrismFrame('to-mappool', 1);
  assert.equal(end.displayedScene, 'mappool');
  assert.equal(end.mapCardProgress, 0);
  assert.equal(end.rosterProgress, 1);
  assert.equal(end.mappoolHeadProgress, 1);
});

test('transition decision respects silent baselines, reduced motion, and mid-flight interruptions', () => {
  assert.deepEqual(decidePrismTransition({
    displayedScene: 'mappool', targetScene: 'playing', active: false, motionReady: false, reducedMotion: false,
  }), { action: 'noop' });
  assert.deepEqual(decidePrismTransition({
    displayedScene: 'mappool', targetScene: 'playing', active: false, motionReady: true, reducedMotion: true,
  }), { action: 'noop' });
  assert.deepEqual(decidePrismTransition({
    displayedScene: 'mappool', targetScene: 'playing', active: false, motionReady: true, reducedMotion: false,
  }), { action: 'start', direction: 'to-playing', initialProgress: 0 });
  // Reversing back before swap with doors already partially closed opens back smoothly from current position.
  const closingFrame = evaluatePrismFrame('to-playing', 0.16);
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
    assert.ok(Math.abs(handoff.rightX - closingFrame.rightX) < 0.01);
  }
  // Reversing back during closed hold after swapAt keeps doors 100% closed (no Playing flash!).
  const enterPh = prismPhases('to-playing');
  const closedAfterSwap = evaluatePrismFrame('to-playing', enterPh.swapAt + 0.05);
  assert.equal(closedAfterSwap.displayedScene, 'playing');
  assert.equal(closedAfterSwap.leftX, 0);
  const holdReverse = decidePrismTransition({
    displayedScene: 'playing', targetScene: 'mappool', active: true,
    currentDirection: 'to-playing', currentFrame: closedAfterSwap, motionReady: true, reducedMotion: false,
  });
  assert.equal(holdReverse.action, 'start');
  if (holdReverse.action === 'start') {
    assert.equal(holdReverse.direction, 'to-mappool');
    const handoff = evaluatePrismFrame('to-mappool', holdReverse.initialProgress);
    assert.equal(handoff.leftX, 0);
    assert.equal(handoff.rightX, 0);
    assert.equal(handoff.displayedScene, 'playing');
  }
  // Reversing while doors are partially open matches exact door position and score bar with zero jump.
  const openingFrame = evaluatePrismFrame('to-playing', enterPh.holdEnd + 0.12);
  assert.equal(openingFrame.displayedScene, 'playing');
  assert.ok(openingFrame.leftX < 0 && openingFrame.leftX > -PRISM_TIMING.doorTravelPx);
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
    assert.ok(Math.abs(handoff.rightX - openingFrame.rightX) < 0.01);
    assert.ok(Math.abs(handoff.scoreBarProgress - openingFrame.scoreBarProgress) < 0.001);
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
  const leaveOpening = evaluatePrismFrame('to-mappool', leavePh.holdEnd + 0.15);
  const p = prismReversalProgress('to-playing', leaveOpening);
  const handoff = evaluatePrismFrame('to-playing', p);
  assert.ok(Math.abs(handoff.leftX - leaveOpening.leftX) < 0.01);
  assert.equal(handoff.displayedScene, 'mappool');
});

test('Ban/Pick confirmation arriving during Playing -> Mappool is deferred and plays once the pool is uncovered', () => {
  const scope = 'match:synced:1';
  const baseline = ['open', null] as const;
  const picked = ['picked', 'a'] as const;

  // Mid-transition: pool obscured by prism doors; card updates mark, emphasis holds baseline.
  const during = resolveMapConfirmEmphasis(picked, baseline, true);
  assert.deepEqual(during.value, baseline);
  const prevBinding = { value: during.value, scope, enabled: true, visible: false, when: during.when, kind: 'confirm' as const };

  // Transition ends: pool uncovered, emphasis switches from frozen baseline to live Pick.
  const after = resolveMapConfirmEmphasis(picked, baseline, false);
  const nextBinding = { value: after.value, scope, enabled: true, visible: true, when: after.when, kind: 'confirm' as const };
  assert.equal(shouldEmphasize(nextBinding, prevBinding), true);

  // Unchanged pre-existing Pick does not replay after transition.
  const unchangedDuring = resolveMapConfirmEmphasis(picked, picked, true);
  const unchangedAfter = resolveMapConfirmEmphasis(picked, picked, false);
  assert.equal(shouldEmphasize(
    { value: unchangedAfter.value, scope, enabled: true, visible: true, when: unchangedAfter.when, kind: 'confirm' },
    { value: unchangedDuring.value, scope, enabled: true, visible: false, when: unchangedDuring.when, kind: 'confirm' },
  ), false);

  // Retracted Pick during transition does not fire.
  const retractedAfter = resolveMapConfirmEmphasis(baseline, picked, false);
  assert.equal(shouldEmphasize(
    { value: retractedAfter.value, scope, enabled: true, visible: true, when: retractedAfter.when, kind: 'confirm' },
    { value: picked, scope, enabled: true, visible: false, when: true, kind: 'confirm' },
  ), false);
});

test('buildPrismCallout formats Pick, EX, TB, missing map, and strips duplicate difficulty suffix', () => {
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

test('background dynamic layers keep continuous timelines and fade opacity across Playing <-> Mappool', () => {
  const lazerCss = readFileSync(new URL('../ui/lazer-ribbons.css', import.meta.url), 'utf8');
  const broadcastCss = readFileSync(new URL('../ui/broadcast.css', import.meta.url), 'utf8');
  const lazerVue = readFileSync(new URL('../ui/components/LazerRibbonEdge.vue', import.meta.url), 'utf8');
  const ambientVue = readFileSync(new URL('../ui/components/BroadcastAmbient.vue', import.meta.url), 'utf8');

  // Never alter CSS animation-duration per scene (would jump ribbon timelines).
  assert.doesNotMatch(lazerCss, /--ribbon-pace/);
  assert.match(lazerCss, /animation:\s*lazer-ribbon-drift\s+var\(--ribbon-duration\)\s+linear\s+var\(--ribbon-delay\)\s+infinite/);
  assert.match(lazerVue, /updatePlaybackRate/);

  // Never toggle ribbons or ambient diamonds via display: none between scenes.
  assert.doesNotMatch(lazerCss, /display:\s*none/);
  assert.match(lazerCss, /\.lazer-ribbon-layer\s*\{[\s\S]*transition:\s*opacity\s+\d+ms/);
  assert.match(lazerCss, /\.broadcast-canvas\[data-current-scene='playing'\]\s+\.lazer-ribbon-layer--extra\s*\{\s*opacity:\s*0;\s*\}/);
  assert.match(lazerCss, /\.broadcast-canvas\[data-current-scene='mappool'\]\s+\.ambient-layer--full\s*\{\s*opacity:\s*0;\s*\}/);
  assert.match(lazerCss, /\.broadcast-canvas\[data-current-scene='playing'\]\s+\.ambient-layer--mid/);

  // Nested diamond layers and ribbon layers remain mounted.
  assert.match(ambientVue, /name:\s*'base'/);
  assert.match(ambientVue, /name:\s*'mid'/);
  assert.match(ambientVue, /name:\s*'full'/);
  assert.match(lazerVue, /lazer-ribbon-layer--base/);
  assert.match(lazerVue, /lazer-ribbon-layer--extra/);

  // Spectrum grid, ambient diamonds, and mood glow layers all fade smoothly and keep permanent gradients.
  assert.match(broadcastCss, /\.spectrum-grid\s*\{[^}]*transition:\s*opacity\s+\d+ms/);
  assert.match(broadcastCss, /\.broadcast-ambient\s*\{[^}]*transition:\s*opacity\s+\d+ms/);
  assert.match(broadcastCss, /\.ambient-layer\s*\{[^}]*transition:\s*opacity\s+\d+ms/);
  assert.match(broadcastCss, /\.canvas-mood-layer\s*\{[^}]*transition:\s*opacity\s+\d+ms/);
  assert.match(broadcastCss, /\.canvas-mood-layer--lead-left\s*\{[^}]*background:/);
  assert.match(broadcastCss, /\.canvas-mood-layer--lead-right\s*\{[^}]*background:/);
});

test('prism transition keeps per-frame animation compositor-only and avoids root CSS variable churn or SVG blur', () => {
  const appVue = readFileSync(new URL('../ui/App.vue', import.meta.url), 'utf8');
  const prismVue = readFileSync(new URL('../ui/components/PrismSceneTransition.vue', import.meta.url), 'utf8');
  const prismCss = readFileSync(new URL('../ui/prism-transition.css', import.meta.url), 'utf8');

  // Never mutate inherited --prism-* custom properties on .broadcast-canvas every frame.
  assert.doesNotMatch(appVue, /--prism-/);
  // Never rasterize feGaussianBlur filters on 1090x720 doors.
  assert.doesNotMatch(prismVue, /<feGaussianBlur/);
  // Never animate non-composited background/border color-mix or clip-path on footers.
  assert.doesNotMatch(prismCss, /\.roster-footer[\s\S]*color-mix/);
  assert.doesNotMatch(prismCss, /\.score-stage[\s\S]*clip-path/);
});
