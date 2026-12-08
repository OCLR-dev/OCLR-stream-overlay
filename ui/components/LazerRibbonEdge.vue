<script setup lang="ts">
import { reactive } from 'vue';
import { useOverlay } from '../useOverlay';
const { displayedScene } = useOverlay();
// Randomize once on mount and again at each ribbon's invisible loop boundary.
// Reactive match updates never regenerate this independent decorative state.
type BandName = 'field' | 'top' | 'bottom';
type Ribbon = { x: number; y: number; length: number; thickness: number; tone: string; alpha: number; duration: number; delay: number };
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
const bands = reactive(([
  { name: 'field', count: 12 }, { name: 'top', count: 8 }, { name: 'bottom', count: 18 },
] as const).map(band => ({
  name: band.name,
  ribbons: Array.from({ length: band.count }, (_, index): Ribbon => {
    const duration = band.name === 'field' ? between(42, 54) : between(30, 54);
    return {
      ...appearance(band.name, (index + Math.random()) / band.count * 100),
      duration,
      delay: -Math.random() * duration,
    };
  }),
})));
function renew(event: AnimationEvent, name: BandName, ribbon: Ribbon) {
  if (event.animationName !== 'lazer-ribbon-drift') return;
  // Keep duration and delay stable: changing them would jump the animation
  // timeline. New geometry appears only after the next fade-in has started.
  Object.assign(ribbon, appearance(name));
}
</script>

<template>
  <div v-show="displayedScene === 'roll' || displayedScene === 'playing' || displayedScene === 'mappool' || displayedScene === 'victory'" class="lazer-ribbon-edge" aria-hidden="true">
    <div class="lazer-prism-wash"></div>
    <div v-for="band in bands" :key="band.name" class="lazer-ribbon-band" :class="`lazer-ribbon-band--${band.name}`">
      <div v-if="band.name === 'bottom'" class="lazer-ribbon-foot"></div>
      <span v-for="(ribbon, index) in band.ribbons" :key="index" class="lazer-ribbon" :data-tone="ribbon.tone"
        @animationiteration.self="renew($event, band.name, ribbon)"
        :style="{ left: `${ribbon.x}%`, top: `${ribbon.y}px`, width: `${ribbon.length}px`, height: `${ribbon.thickness}px`,
          '--ribbon-alpha': ribbon.alpha, '--ribbon-duration': `${ribbon.duration}s`, '--ribbon-delay': `${ribbon.delay}s` }"></span>
    </div>
  </div>
</template>
