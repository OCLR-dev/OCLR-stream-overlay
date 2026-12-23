import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldEmphasize, vEmphasize, vSceneReveal } from '../ui/motion.ts';

const scope = 'match:connected:1';
test('presentation compares semantic values, retaining unknown and real zero', () => {
  assert.equal(shouldEmphasize({ value: [0, null], scope }, { value: [0, null], scope }), false);
  assert.equal(shouldEmphasize({ value: 0, scope }, { value: null, scope }), true);
  assert.equal(shouldEmphasize({ value: ['banned', 'A Ban'], scope }, { value: ['open', '未选'], scope }), true);
  assert.equal(shouldEmphasize({ value: 1, scope }, { value: 2, scope }), true); // Retraction/correction is also a change.
});

test('load/reconnect/new match baselines and hidden scenes never replay history', () => {
  assert.equal(shouldEmphasize({ value: 6, scope: 'match:connected:2' }, { value: 0, scope }), false);
  assert.equal(shouldEmphasize({ value: 6, scope: 'new-match:connected:1' }, { value: 0, scope }), false);
  assert.equal(shouldEmphasize({ value: 6, scope, enabled: false }, { value: 0, scope }), false);
  assert.equal(shouldEmphasize({ value: 6, scope }, { value: 0, scope, enabled: false }), false);
});

test('a fresh Pick can emphasize on the same update that reveals the pool, while earlier hidden Picks stay silent', () => {
  const previous = { value: ['open', null], scope, enabled: true, visible: false, kind: 'confirm' as const };
  const picked = { ...previous, value: ['picked', 'b'], visible: true };
  assert.equal(shouldEmphasize(picked, previous), true);
  assert.equal(shouldEmphasize({ ...picked, visible: false }, previous), false);
  assert.equal(shouldEmphasize(picked, { ...picked, visible: false }), false);
  assert.equal(shouldEmphasize(picked, { ...previous, enabled: false }), false);
});

test('rapid emphasis replaces the old animation; live totals/no-op values do not restart it', () => {
  const preference = { matches: false, addEventListener(_, handler) { this.change = handler; } };
  globalThis.matchMedia = () => preference;
  const animations = [];
  const element = { animate(frames, options) {
    const animation = { frames, options, cancelled: false, cancel() { this.cancelled = true; this.oncancel?.(); } };
    animations.push(animation); return animation;
  } };
  const update = (value, oldValue) => vEmphasize.updated(element, { value, oldValue });
  update({ value: 1, scope }, { value: 0, scope });
  update({ value: 2, scope }, { value: 1, scope });
  assert.equal(animations.length, 2);
  assert.equal(animations[0].cancelled, true);
  update({ value: 2, scope }, { value: 2, scope });
  assert.equal(animations.length, 2);
  // Switching preference mid-emphasis immediately cancels native animations.
  preference.matches = true; preference.change({ matches: true });
  assert.equal(animations[1].cancelled, true);
  update({ value: 3, scope }, { value: 2, scope });
  assert.equal(animations.length, 2);
  preference.matches = false;
  update({ value: 4, scope }, { value: 3, scope });
  update({ value: 6, scope: 'reconnected' }, { value: 4, scope });
  assert.equal(animations[2].cancelled, true);
  assert.equal(animations.length, 3);
  // BAN uses Paper & Ink stamp impact (scale + slight tilt) and soft fade-out.
  update({ value: ['banned', 'a'], scope, kind: 'confirm' }, { value: ['open', null], scope });
  assert.equal(animations[3].options.duration, 2100);
  assert.equal(animations[3].frames[0].opacity, 0);
  assert.match(String(animations[3].frames[0].transform), /scale\(1\.42\)/);
  assert.equal(animations[3].frames[3].offset, .79);
  assert.equal(animations[3].frames[3].opacity, 1);
  assert.equal(animations[3].frames[4].opacity, 0);
  update({ value: ['banned', 'b'], scope, kind: 'confirm' }, { value: ['open', null], scope });
  assert.equal(animations[4].options.duration, 2100);
  assert.match(String(animations[4].frames[0].transform), /scale\(1\.42\)/);
  // PICK uses directional ink ribbon sweep (Blue right-to-left, Red left-to-right).
  update({ value: ['picked', 'b'], scope, kind: 'confirm' }, { value: ['open', null], scope });
  assert.equal(animations[5].options.duration, 2200);
  assert.equal(animations[5].frames[0].clipPath, 'inset(0 0 0 100%)');
  assert.equal(animations[5].frames[1].clipPath, 'inset(0 0 0 0%)');
  assert.equal(animations[5].frames[2].offset, .78);
  assert.equal(animations[5].frames[3].clipPath, 'inset(0 100% 0 0)');
  update({ value: ['picked', 'a'], scope, kind: 'confirm' }, { value: ['open', null], scope });
  assert.equal(animations[6].options.duration, 2200);
  assert.equal(animations[6].frames[0].clipPath, 'inset(0 100% 0 0)');
  assert.equal(animations[6].frames[1].clipPath, 'inset(0 0% 0 0)');
  assert.equal(animations[6].frames[3].clipPath, 'inset(0 0 0 100%)');

  vEmphasize.beforeUnmount(element);
  delete globalThis.matchMedia;
});


test('confirmation ignores used/open states, display-name edits and unchanged diamond fill', () => {
  assert.equal(shouldEmphasize({ value: ['used', 'a'], scope, when: false }, { value: ['picked', 'a'], scope }), false);
  assert.equal(shouldEmphasize({ value: ['banned', 'a'], scope }, { value: ['banned', 'a'], scope }), false);
  assert.equal(shouldEmphasize({ value: true, scope }, { value: true, scope }), false);
  assert.equal(shouldEmphasize({ value: false, scope }, { value: true, scope }), true);
});

test('scene entry targets safe surfaces, cancels on rapid switch and stays silent on reconnect', () => {
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  const animations = [];
  const surface = capture => ({
    classList: { contains: () => false },
    matches: () => false,
    querySelector: () => capture ? {} : null,
    animate(frames, options) {
      const animation = { frames, options, cancelled: false, cancel() { this.cancelled = true; this.oncancel?.(); } };
      animations.push(animation); return animation;
    }
  });
  const footer = surface(false), captureAncestor = surface(true);
  const stack = { contains: e => e === footer, querySelector: () => ({ contains: e => e === footer, querySelectorAll: () => [footer, captureAncestor] }) };
  const update = (value, oldValue) => vSceneReveal.updated(stack, { value, oldValue });
  update({ value: 'playing', scope }, { value: 'mappool', scope });
  assert.equal(animations.length, 1);
  assert.equal(animations[0].options.duration, 460);
  assert.equal(animations[0].frames[0].opacity, 0);
  // Travel settles before the budget ends so it never crawls into place.
  assert.equal(animations[0].frames[1].offset, .86);
  assert.equal(animations[0].frames[1].transform, 'translateY(0)');
  update({ value: 'playing', scope }, { value: 'playing', scope }); // Duplicate SSE / score ticks.
  assert.equal(animations.length, 1);
  update({ value: 'waiting', scope }, { value: 'playing', scope });
  assert.equal(animations[0].cancelled, true);
  assert.equal(animations.length, 2);
  update({ value: 'victory', scope: 'reconnected' }, { value: 'waiting', scope });
  assert.equal(animations[1].cancelled, true);
  assert.equal(animations.length, 2);
  update({ value: 'playing', scope, enabled: true }, { value: 'waiting', scope, enabled: false });
  assert.equal(animations.length, 2);
  vSceneReveal.beforeUnmount(stack);
  delete globalThis.matchMedia;
});

test('incoming scene reveal preserves its child Pick confirmation but scope changes cancel it', () => {
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  const animations = [];
  const element = { animate() {
    const animation = { cancelled: false, cancel() { this.cancelled = true; this.oncancel?.(); } };
    animations.push(animation); return animation;
  } };
  const scene = { contains: e => e === element, querySelectorAll: () => [] };
  const stack = { contains: e => e === element, querySelector: () => scene };
  vEmphasize.updated(element, { value: { value: ['picked', 'b'], scope, enabled: true, visible: true, kind: 'confirm' },
    oldValue: { value: ['open', null], scope, enabled: true, visible: false, kind: 'confirm' } });
  assert.equal(animations.length, 1);
  vSceneReveal.updated(stack, { value: { value: 'mappool', scope }, oldValue: { value: 'playing', scope } });
  assert.equal(animations[0].cancelled, false);
  vSceneReveal.updated(stack, { value: { value: 'mappool', scope: 'reconnected' }, oldValue: { value: 'mappool', scope } });
  assert.equal(animations[0].cancelled, true);
  vEmphasize.beforeUnmount(element);
  delete globalThis.matchMedia;
});

test('Roll and BP show their main panels immediately even when scene animations stall', t => {
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  t.after(() => { delete globalThis.matchMedia; });
  const animated: string[] = [];
  const makeElement = (className: string) => ({
    classList: { contains: () => false },
    matches: (selector: string) => selector.split(', ').some(part => part === `.${className}`),
    querySelector: () => null,
    animate() {
      animated.push(className);
      return { cancel() {} };
    }
  });
  const footer = makeElement('roster-footer');
  for (const [value, className] of [['roll', 'roll-body'], ['mappool', 'mappool-body']]) {
    const panel = makeElement(className);
    const scene = { contains: () => true, querySelectorAll: () => [panel, footer] };
    const stack = { contains: () => true, querySelector: () => scene };
    vSceneReveal.updated(stack, { value: { value, scope }, oldValue: { value: 'waiting', scope } });
    vSceneReveal.beforeUnmount(stack);
  }
  assert.deepEqual(animated, ['roster-footer', 'roster-footer']);
});

test('Roll <-> Mappool keeps shared RosterFooter steady and Roll First Pick/Ban animations fire cleanly', t => {
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  t.after(() => { delete globalThis.matchMedia; });

  // Roll <-> Mappool skips animating the shared RosterFooter so it never flickers.
  const animated: string[] = [];
  const footer = {
    classList: { contains: (cls: string) => cls === 'roster-footer' },
    matches: () => false,
    querySelector: () => null,
    animate() {
      animated.push('roster-footer');
      return { cancel() {} };
    },
  };
  const scene = { contains: () => true, querySelectorAll: () => [footer] };
  const stack = { contains: () => true, querySelector: () => scene };
  vSceneReveal.updated(stack, { value: { value: 'mappool', scope }, oldValue: { value: 'roll', scope } });
  vSceneReveal.updated(stack, { value: { value: 'roll', scope }, oldValue: { value: 'mappool', scope } });
  vSceneReveal.beforeUnmount(stack);
  assert.deepEqual(animated, []);

  // Roll First Pick / First Ban / Lock / Sheen emphasis animations fire only on active changes.
  const runs: Array<{ frames: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean }> = [];
  const el = {
    animate(frames: Keyframe[], options: KeyframeAnimationOptions) {
      const anim = { frames, options, cancelled: false, cancel() { this.cancelled = true; } };
      runs.push(anim);
      return anim;
    },
  };
  vEmphasize.updated(el, {
    value: { value: 'a', scope, enabled: true, when: true, kind: 'roll-choice' },
    oldValue: { value: null, scope, enabled: true, when: false, kind: 'roll-choice' },
  });
  vEmphasize.updated(el, {
    value: { value: 'b', scope, enabled: true, when: true, kind: 'roll-choice-right' },
    oldValue: { value: null, scope, enabled: true, when: false, kind: 'roll-choice-right' },
  });
  vEmphasize.updated(el, {
    value: { value: true, scope, enabled: true, when: true, kind: 'roll-lock' },
    oldValue: { value: false, scope, enabled: true, when: false, kind: 'roll-lock' },
  });
  vEmphasize.updated(el, {
    value: { value: 'a:b', scope, enabled: true, when: true, kind: 'roll-sheen' },
    oldValue: { value: null, scope, enabled: true, when: false, kind: 'roll-sheen' },
  });
  assert.equal(runs.length, 4);
  assert.match(String(runs[0].frames[0].transform), /translate3d\(-18px/);
  assert.match(String(runs[1].frames[0].transform), /translate3d\(18px/);
  assert.equal(runs[2].options.duration, 400);
  assert.equal(runs[3].options.duration, 540);
  vEmphasize.beforeUnmount(el);
});
