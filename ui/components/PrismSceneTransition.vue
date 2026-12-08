<script setup lang="ts">
import { computed } from 'vue';
import type { PrismDirection, PrismFrame } from '../prismTransition';
import { modColorStyle } from '../modColors';
import oclrLogo from '../assets/oclr-logo-white.svg';
import '../prism-transition.css';

export interface PrismMapCallout {
  hasMap: boolean;
  slot: string;
  mod: string | null;
  kicker: string;
  title: string;
  subtitle: string;
  accentTone: 'a' | 'b' | 'tb' | 'neutral';
}

const props = defineProps<{
  active: boolean;
  scale: number;
  direction: PrismDirection;
  frame: PrismFrame;
  callout: PrismMapCallout;
}>();

const showMapCallout = computed(() => props.direction === 'to-playing' && props.callout.hasMap);
const showReturnBrand = computed(() => props.direction === 'to-mappool' || !props.callout.hasMap);

const edgeStrokeLeft = computed(() => (props.callout.accentTone === 'tb' ? '#ffcc22' : '#ff4d6d'));
const edgeStrokeRight = computed(() => (props.callout.accentTone === 'tb' ? '#ffcc22' : '#3d8bff'));

const shellStyle = computed(() => {
  const modVars = props.callout.mod ? modColorStyle(props.callout.mod) : {};
  return {
    transform: `scale(${props.scale})`,
    '--prism-mod-bg': modVars['--mod-bg'] || '#42277D',
    '--prism-mod-ink': modVars['--mod-ink'] || '#ffffff',
  };
});

const leftDoorStyle = computed(() => ({
  transform: `translate3d(${props.frame.leftX.toFixed(1)}px, 0, 0)`,
}));
const rightDoorStyle = computed(() => ({
  transform: `translate3d(${props.frame.rightX.toFixed(1)}px, 0, 0)`,
}));
const beamStyle = computed(() => ({
  opacity: props.frame.beamOpacity.toFixed(3),
  transform: `scaleX(${props.frame.beamScaleX.toFixed(3)})`,
}));
const enterStageStyle = computed(() => ({
  opacity: props.frame.enterOpacity.toFixed(3),
  transform: `scale(${props.frame.enterScale.toFixed(4)})`,
}));
const returnBrandStyle = computed(() => {
  // When entering Playing without a prepared map, reuse the enter hold envelope.
  const opacity = props.direction === 'to-mappool' ? props.frame.returnOpacity : props.frame.enterOpacity * 0.92;
  const scale = props.direction === 'to-mappool' ? props.frame.returnScale : props.frame.enterScale;
  return {
    opacity: opacity.toFixed(3),
    transform: `scale(${scale.toFixed(4)})`,
  };
});
</script>

<template>
  <div v-if="active" class="prism-transition-shell" data-prism-transition
    :data-direction="direction" :data-accent-tone="callout.accentTone"
    :style="shellStyle" aria-hidden="true">
    <div class="prism-arena-band">
      <div class="prism-door prism-door--left" :style="leftDoorStyle">
        <div class="prism-door-fill"></div>
        <svg class="prism-door-svg" viewBox="0 0 1090 720" focusable="false">
          <defs>
            <filter id="prismEdgeGlowL" x="-20%" y="-10%" width="140%" height="120%">
              <feGaussianBlur stdDeviation="6" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <line x1="1088" y1="0" x2="832" y2="720" :stroke="edgeStrokeLeft" stroke-width="5" filter="url(#prismEdgeGlowL)" />
          <line x1="1076" y1="0" x2="820" y2="720" stroke="rgba(255,255,255,0.22)" stroke-width="1.5" />
        </svg>
      </div>

      <div class="prism-door prism-door--right" :style="rightDoorStyle">
        <div class="prism-door-fill"></div>
        <svg class="prism-door-svg" viewBox="0 0 1090 720" focusable="false">
          <defs>
            <filter id="prismEdgeGlowR" x="-20%" y="-10%" width="140%" height="120%">
              <feGaussianBlur stdDeviation="6" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <line x1="258" y1="0" x2="2" y2="720" :stroke="edgeStrokeRight" stroke-width="5" filter="url(#prismEdgeGlowR)" />
          <line x1="270" y1="0" x2="14" y2="720" stroke="rgba(255,255,255,0.22)" stroke-width="1.5" />
        </svg>
      </div>

      <div class="prism-beam" :style="beamStyle"></div>

      <div v-if="showMapCallout" class="prism-center-stage" :style="enterStageStyle">
        <div class="prism-emblem">
          <div class="prism-diamond-outer"></div>
          <div class="prism-diamond-core"></div>
          <span class="prism-slot-text">{{ callout.slot }}</span>
        </div>
        <div class="prism-map-plate">
          <span class="prism-kicker">{{ callout.kicker }}</span>
          <div class="prism-title">{{ callout.title }}</div>
          <div v-if="callout.subtitle" class="prism-sub">{{ callout.subtitle }}</div>
        </div>
      </div>

      <div v-if="showReturnBrand" class="prism-return-mark" :style="returnBrandStyle">
        <div class="prism-return-diamond"></div>
        <img class="prism-return-logo" :src="oclrLogo" alt="" width="96" height="30" decoding="async" />
      </div>
    </div>
  </div>
</template>
