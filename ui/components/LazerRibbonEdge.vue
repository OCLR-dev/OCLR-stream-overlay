<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useOverlay } from '../useOverlay';
import type { Scene } from '../model';
const { displayedScene } = useOverlay();
// Randomize once on mount and again at each ribbon's invisible loop boundary.
// Reactive match updates never regenerate this independent decorative state.
type BandName = 'field' | 'top' | 'bottom';
type Ribbon = { id: number; x: number; y: number; length: number; thickness: number; tone: string; alpha: number; duration: number; delay: number };
const between = (min: number, max: number) => min + Math.random() * (max - min);
function appearance(name: BandName, x = between(0, 100)) {
  return {
    x,
    y: name === 'field' ? between(200, 940) : name === 'top' ? between(132, 174) : between(24, 196),
    length: Math.round(160 + Math.random() ** 1.35 * 320),
    thickness: name === 'top' ? between(10, 18) : name === 'field' ? between(26, 68) : between(14, 58),
    tone: Math.random() < .46 ? 'violet' : x < 45 ? 'pink' : 'ice',
    alpha: name === 'top' ? between(.14, .22) : name === 'field' ? between(.14, .22) : between(.20, .30),
  };
}
// Partition each band into base (always rendered) and extra (smoothly faded out
// in Playing) so ribbons never pop in/out via display: none across transitions.
const bands = reactive(([
  { name: 'field', count: 12, baseCount: 12 },
  { name: 'top', count: 8, baseCount: 6 },
  { name: 'bottom', count: 18, baseCount: 12 },
] as const).map(band => {
  const all = Array.from({ length: band.count }, (_, index): Ribbon => {
    const duration = band.name === 'field' ? between(42, 54) : between(30, 54);
    return {
      id: index,
      ...appearance(band.name, (index + Math.random()) / band.count * 100),
      duration,
      delay: -Math.random() * duration,
    };
  });
  return {
    name: band.name,
    base: all.slice(0, band.baseCount),
    extra: all.slice(band.baseCount),
  };
}));

const visible = computed(() =>
  displayedScene.value === 'roll' || displayedScene.value === 'playing' ||
  displayedScene.value === 'mappool' || displayedScene.value === 'victory');

// Keep CSS animation-duration constant so scene changes never jump a ribbon's
// timeline; adjust drift speed seamlessly via Web Animations playbackRate.
const ribbonPlaybackRates: Partial<Record<Scene, number>> = {
  mappool: 1 / 0.83,
  playing: 1,
  roll: 1 / 1.1,
  victory: 1 / 1.28,
};

const root = ref<HTMLElement | null>(null);
let syncRaf = 0;

function applyPlaybackRate(scene: Scene) {
  const el = root.value;
  if (!el || typeof el.getAnimations !== 'function') return;
  const rate = ribbonPlaybackRates[scene] ?? 1;
  for (const anim of el.getAnimations({ subtree: true })) {
    const name = (anim as CSSAnimation).animationName;
    if (name !== 'lazer-ribbon-drift') continue;
    if (Math.abs(anim.playbackRate - rate) < 1e-3) continue;
    if (typeof anim.updatePlaybackRate === 'function') anim.updatePlaybackRate(rate);
    else anim.playbackRate = rate;
  }
}

function syncPlaybackRate(scene: Scene, alsoNextFrame = false) {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(syncRaf);
  applyPlaybackRate(scene);
  if (alsoNextFrame && typeof requestAnimationFrame === 'function') {
    syncRaf = requestAnimationFrame(() => {
      syncRaf = 0;
      applyPlaybackRate(displayedScene.value);
    });
  }
}

onMounted(() => {
  if (visible.value) syncPlaybackRate(displayedScene.value, true);
});

watch(displayedScene, (scene, prev) => {
  if (!visible.value) return;
  const wasVisible = prev === 'roll' || prev === 'playing' || prev === 'mappool' || prev === 'victory';
  syncPlaybackRate(scene, !wasVisible);
}, { flush: 'post' });

onUnmounted(() => {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(syncRaf);
});

function renew(event: AnimationEvent, name: BandName, ribbon: Ribbon) {
  if (event.animationName !== 'lazer-ribbon-drift') return;
  // Keep duration and delay stable: changing them would jump the animation
  // timeline. New geometry appears only after the next fade-in has started.
  Object.assign(ribbon, appearance(name));
}
</script>

<template>
  <div ref="root" v-show="visible" class="lazer-ribbon-edge" aria-hidden="true">
    <div class="lazer-prism-wash"></div>
    <div v-for="band in bands" :key="band.name" class="lazer-ribbon-band" :class="`lazer-ribbon-band--${band.name}`">
      <div v-if="band.name === 'bottom'" class="lazer-ribbon-foot"></div>
      <div class="lazer-ribbon-layer lazer-ribbon-layer--base">
        <span v-for="ribbon in band.base" :key="ribbon.id" class="lazer-ribbon" :data-tone="ribbon.tone"
          @animationiteration.self="renew($event, band.name, ribbon)"
          :style="{ left: `${ribbon.x}%`, top: `${ribbon.y}px`, width: `${ribbon.length}px`, height: `${ribbon.thickness}px`,
            '--ribbon-alpha': ribbon.alpha, '--ribbon-duration': `${ribbon.duration}s`, '--ribbon-delay': `${ribbon.delay}s` }"></span>
      </div>
      <div v-if="band.extra.length" class="lazer-ribbon-layer lazer-ribbon-layer--extra">
        <span v-for="ribbon in band.extra" :key="ribbon.id" class="lazer-ribbon" :data-tone="ribbon.tone"
          @animationiteration.self="renew($event, band.name, ribbon)"
          :style="{ left: `${ribbon.x}%`, top: `${ribbon.y}px`, width: `${ribbon.length}px`, height: `${ribbon.thickness}px`,
            '--ribbon-alpha': ribbon.alpha, '--ribbon-duration': `${ribbon.duration}s`, '--ribbon-delay': `${ribbon.delay}s` }"></span>
      </div>
    </div>
  </div>
</template>
