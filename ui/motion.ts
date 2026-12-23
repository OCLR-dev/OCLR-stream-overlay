import { onUnmounted, ref, watch, type Directive, type Ref } from 'vue';

interface Emphasis {
  value: unknown;
  scope: string;
  enabled?: boolean;
  visible?: boolean;
  kind?: 'panel' | 'winner' | 'confirm' | 'pip' | 'roll-choice' | 'roll-choice-right' | 'roll-lock' | 'roll-sheen';
  when?: boolean;
}

// Presentation only: never queue animations or write back to match state.
const running = new Map<HTMLElement, Animation>();
const cardRunning = new Map<HTMLElement, Animation>();
let preference: MediaQueryList | undefined;
function reducedMotion() {
  if (!preference) {
    preference = matchMedia('(prefers-reduced-motion: reduce)');
    preference.addEventListener('change', event => {
      if (event.matches) {
        for (const animation of running.values()) animation.cancel();
        for (const animation of cardRunning.values()) animation.cancel();
      }
    });
  }
  return preference.matches;
}
export function shouldEmphasize(next: Emphasis, previous: Emphasis) {
  return next.when !== false && next.enabled !== false && previous.enabled !== false && next.visible !== false &&
    (previous.visible !== false || next.kind === 'confirm') && next.scope === previous.scope &&
    JSON.stringify(next.value) !== JSON.stringify(previous.value);
}

function cancelEmphasis(element: HTMLElement) {
  running.get(element)?.cancel();
  running.delete(element);
  cardRunning.get(element)?.cancel();
  cardRunning.delete(element);
}

function emphasize(element: HTMLElement, kind?: Emphasis['kind'], value?: unknown) {
  cancelEmphasis(element);
  if (kind === 'confirm') {
    const isBan = Array.isArray(value) && value[0] === 'banned';
    const team = Array.isArray(value) ? value[1] : null;
    const fromRight = !isBan && team === 'b';
    const frames: Keyframe[] = isBan
      // BAN: decisive ink stamp press onto xuan paper, clear hold, clean lift-off.
      ? [
          { opacity: 0, transform: 'scale(1.42) rotate(-5.5deg)', easing: 'cubic-bezier(.14, 1, .28, 1)' },
          { opacity: 1, transform: 'scale(0.95) rotate(-1.4deg)', offset: .1, easing: 'ease-out' },
          { opacity: 1, transform: 'scale(1) rotate(-2deg)', offset: .15 },
          { opacity: 1, transform: 'scale(1) rotate(-2deg)', offset: .79, easing: 'ease-in' },
          { opacity: 0, transform: 'scale(0.98) rotate(-2deg)' },
        ]
      // PICK: directional ink ribbon sweeps from the picking team's side, holds, then pulls off unveiling the focused card.
      : fromRight
        ? [
            { opacity: 1, clipPath: 'inset(0 0 0 100%)', easing: 'cubic-bezier(.14, 1, .28, 1)' },
            { opacity: 1, clipPath: 'inset(0 0 0 0%)', offset: .13 },
            { opacity: 1, clipPath: 'inset(0 0 0 0%)', offset: .78, easing: 'cubic-bezier(.4, 0, .2, 1)' },
            { opacity: 1, clipPath: 'inset(0 100% 0 0)' },
          ]
        : [
            { opacity: 1, clipPath: 'inset(0 100% 0 0)', easing: 'cubic-bezier(.14, 1, .28, 1)' },
            { opacity: 1, clipPath: 'inset(0 0% 0 0)', offset: .13 },
            { opacity: 1, clipPath: 'inset(0 0% 0 0)', offset: .78, easing: 'cubic-bezier(.4, 0, .2, 1)' },
            { opacity: 1, clipPath: 'inset(0 0 0 100%)' },
          ];
    const duration = isBan ? 2100 : 2200;
    const animation = element.animate(frames, { duration, easing: 'linear' });
    running.set(element, animation);
    animation.onfinish = () => { if (running.get(element) === animation) running.delete(element); };
    animation.oncancel = animation.onfinish;

    const card = typeof element.closest === 'function' ? element.closest<HTMLElement>('.map-entry') : null;
    if (card) {
      const isTb = card.classList.contains('p-tb-card');
      const cardFrames: Keyframe[] = isBan
        ? [
            { transform: 'scale(1)', easing: 'cubic-bezier(.22, 1, .36, 1)' },
            { transform: 'scale(0.974)', offset: .26, easing: 'ease-out' },
            { transform: 'scale(1)' },
          ]
        : isTb
          ? [
              { transform: 'scale(1)', easing: 'cubic-bezier(.18, 1, .32, 1)' },
              { transform: 'scale(1.024)', offset: .3, easing: 'ease-out' },
              { transform: 'scale(1.012)' },
            ]
          : [
              { transform: 'scale(1)', easing: 'cubic-bezier(.18, 1, .32, 1)' },
              { transform: 'scale(1.044)', offset: .28, easing: 'ease-out' },
              { transform: 'scale(1.022)' },
            ];
      const cardAnim = card.animate(cardFrames, { duration: isBan ? 320 : 440, easing: 'linear' });
      cardRunning.set(element, cardAnim);
      cardAnim.onfinish = () => { if (cardRunning.get(element) === cardAnim) cardRunning.delete(element); };
      cardAnim.oncancel = cardAnim.onfinish;
    }
    return;
  }
  if (kind === 'roll-choice' || kind === 'roll-choice-right') {
    const dx = kind === 'roll-choice-right' ? 18 : -18;
    const frames: Keyframe[] = [
      { opacity: 0.2, transform: `translate3d(${dx}px, 0, 0) scale(0.96)`, easing: 'cubic-bezier(.16, 1, .3, 1)' },
      { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1.025)', offset: .62, easing: 'ease-out' },
      { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
    ];
    const animation = element.animate(frames, { duration: 380, easing: 'linear' });
    running.set(element, animation);
    animation.onfinish = () => { if (running.get(element) === animation) running.delete(element); };
    animation.oncancel = animation.onfinish;
    return;
  }
  if (kind === 'roll-lock') {
    const frames: Keyframe[] = [
      { opacity: 0.55, transform: 'scale(0.9)', easing: 'cubic-bezier(.16, 1, .3, 1)' },
      { opacity: 1, transform: 'scale(1.06)', offset: .45, easing: 'ease-out' },
      { opacity: 1, transform: 'scale(1)' },
    ];
    const animation = element.animate(frames, { duration: 400, easing: 'linear' });
    running.set(element, animation);
    animation.onfinish = () => { if (running.get(element) === animation) running.delete(element); };
    animation.oncancel = animation.onfinish;
    return;
  }
  if (kind === 'roll-sheen') {
    const frames: Keyframe[] = [
      { opacity: 0, transform: 'translate3d(-110%, 0, 0) skewX(-18deg)', easing: 'cubic-bezier(.22, 1, .36, 1)' },
      { opacity: 0.32, transform: 'translate3d(-10%, 0, 0) skewX(-18deg)', offset: .35, easing: 'cubic-bezier(.22, 1, .36, 1)' },
      { opacity: 0, transform: 'translate3d(120%, 0, 0) skewX(-18deg)' },
    ];
    const animation = element.animate(frames, { duration: 540, easing: 'linear' });
    running.set(element, animation);
    animation.onfinish = () => { if (running.get(element) === animation) running.delete(element); };
    animation.oncancel = animation.onfinish;
    return;
  }
  const frames: Keyframe[] = kind === 'pip'
    ? [{ opacity: .45, transform: 'scale(.82)' }, { opacity: 1, transform: 'scale(1)' }]
    : kind === 'winner'
      ? [{ opacity: .55, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }]
      : kind === 'panel'
        // A long decelerating translate spends its last third under one device
        // pixel. Pixel snapping turns that tail into a held edge plus a 1px
        // hop, which reads as a hitch right before the panel settles. Finish
        // the travel while it still moves about a pixel per frame, then hold.
        ? [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'translateY(0)', offset: .86 }, { opacity: 1, transform: 'translateY(0)' }]
        : [{ opacity: .45 }, { opacity: 1 }];
  const duration = kind === 'panel' ? 460 : kind === 'winner' ? 380 : kind === 'pip' ? 300 : 220;
  const animation = element.animate(frames, { duration, easing: 'cubic-bezier(.2,.7,.3,1)' });
  running.set(element, animation);
  animation.onfinish = () => { if (running.get(element) === animation) running.delete(element); };
  animation.oncancel = animation.onfinish;
}

export const vEmphasize: Directive<HTMLElement, Emphasis> = {
  updated(element, { value, oldValue }) {
    if (!oldValue) return;
    if (value.scope !== oldValue.scope || value.enabled === false || value.visible === false || value.when === false) cancelEmphasis(element);
    if (!shouldEmphasize(value, oldValue) || reducedMotion()) return;
    emphasize(element, value.kind, value.value);
  },
  beforeUnmount: cancelEmphasis
};

// Scene roots and capture ancestors switch instantly. Only these explicitly
// selected information surfaces may enter; outgoing animations never queue.
const sceneSurfaces = ':scope > .scene-footer:not(.playing-footer), :scope > .playing-footer > .map-row, :scope > .scene-body:not(.playing-body):not(.victory-body), .p-vic-frontpage, .p-vic-squad, .p-vic-ledger, .p-victory-dual';
export const vSceneReveal: Directive<HTMLElement, Emphasis> = {
  updated(stack, { value, oldValue }) {
    if (!oldValue) return;
    const scene = stack.querySelector<HTMLElement>(':scope > .scene.is-active');
    if (value.scope !== oldValue.scope || value.enabled === false || value.value !== oldValue.value) {
      // Child directives update first. Preserve a fresh confirmation already
      // started in the incoming scene; cancel outgoing or obsolete-scope work.
      for (const element of running.keys()) if (stack.contains(element) &&
        (value.scope !== oldValue.scope || value.enabled === false || !scene?.contains(element))) cancelEmphasis(element);
    }
    if (!shouldEmphasize(value, oldValue) || reducedMotion()) return;
    const sharedRosterPair = (oldValue.value === 'roll' && value.value === 'mappool')
      || (oldValue.value === 'mappool' && value.value === 'roll');
    scene?.querySelectorAll<HTMLElement>(sceneSurfaces).forEach(element => {
      // A stalled entrance animation must not leave Roll or BP content transparent.
      if (element.matches('.roll-body, .mappool-body')) return;
      // Roll and Mappool share the exact same lower-deck RosterFooter geometry.
      if (sharedRosterPair && element.classList.contains('roster-footer')) return;
      // Guard future layout changes: a surface containing a capture is never animated.
      if (element.matches('[data-game-capture]') || element.querySelector('[data-game-capture]')) return;
      emphasize(element, element.classList.contains('p-vic-frontpage') ? 'winner' : 'panel');
    });
  },
  beforeUnmount(stack) {
    for (const element of running.keys()) if (stack.contains(element)) cancelEmphasis(element);
  }
};

// Establish a silent baseline after load, reconnect or a new match. No appear animation.
export function useMotionReady(scope: Ref<string>) {
  const ready = ref(false);
  let frame = 0;
  watch(scope, () => {
    ready.value = false;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { ready.value = true; });
    });
  }, { immediate: true, flush: 'sync' });
  onUnmounted(() => cancelAnimationFrame(frame));
  return ready;
}
