<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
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

export interface PrismBrand {
  custom: boolean;
  title: string;
  logoMode: 'text' | 'image' | 'hidden';
  logoUrl: string | null;
}

const props = defineProps<{
  active: boolean;
  scale: number;
  direction: PrismDirection;
  callout: PrismMapCallout;
  brand?: PrismBrand | null;
  getFrame: () => PrismFrame;
  subscribeFrame: (listener: (frame: PrismFrame) => void) => () => void;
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

const leftDoorEl = ref<HTMLElement | null>(null);
const rightDoorEl = ref<HTMLElement | null>(null);
const beamEl = ref<HTMLElement | null>(null);
const enterStageEl = ref<HTMLElement | null>(null);
const returnBrandEl = ref<HTMLElement | null>(null);

let stopFrames: (() => void) | null = null;
let lastLeftX = '';
let lastRightX = '';
let lastBeamOp = '';
let lastBeamScale = '';
let lastEnterOp = '';
let lastEnterScale = '';
let lastReturnOp = '';
let lastReturnScale = '';

function resetCache() {
  lastLeftX = '';
  lastRightX = '';
  lastBeamOp = '';
  lastBeamScale = '';
  lastEnterOp = '';
  lastEnterScale = '';
  lastReturnOp = '';
  lastReturnScale = '';
}

function applyFrame(f: PrismFrame) {
  const lx = f.leftX.toFixed(1);
  if (lx !== lastLeftX && leftDoorEl.value) {
    lastLeftX = lx;
    leftDoorEl.value.style.transform = `translate3d(${lx}px, 0, 0)`;
  }

  const rx = f.rightX.toFixed(1);
  if (rx !== lastRightX && rightDoorEl.value) {
    lastRightX = rx;
    rightDoorEl.value.style.transform = `translate3d(${rx}px, 0, 0)`;
  }

  if (beamEl.value) {
    const bo = f.beamOpacity.toFixed(3);
    if (bo !== lastBeamOp) {
      lastBeamOp = bo;
      beamEl.value.style.opacity = bo;
    }
    const bs = f.beamScaleX.toFixed(3);
    if (bs !== lastBeamScale) {
      lastBeamScale = bs;
      beamEl.value.style.transform = `scaleX(${bs})`;
    }
  }

  if (enterStageEl.value) {
    const eo = f.enterOpacity.toFixed(3);
    if (eo !== lastEnterOp) {
      lastEnterOp = eo;
      enterStageEl.value.style.opacity = eo;
    }
    const es = f.enterScale.toFixed(4);
    if (es !== lastEnterScale) {
      lastEnterScale = es;
      enterStageEl.value.style.transform = `translate3d(0, 0, 0) scale(${es})`;
    }
  }

  if (returnBrandEl.value) {
    // When entering Playing without a prepared map, reuse the enter hold envelope.
    const rawOp = props.direction === 'to-mappool' ? f.returnOpacity : f.enterOpacity * 0.92;
    const rawScale = props.direction === 'to-mappool' ? f.returnScale : f.enterScale;
    const ro = rawOp.toFixed(3);
    if (ro !== lastReturnOp) {
      lastReturnOp = ro;
      returnBrandEl.value.style.opacity = ro;
    }
    const rs = rawScale.toFixed(4);
    if (rs !== lastReturnScale) {
      lastReturnScale = rs;
      returnBrandEl.value.style.transform = `translate3d(0, 0, 0) scale(${rs})`;
    }
  }
}

watch(
  [() => props.active, () => props.direction, () => props.callout.hasMap],
  ([active]) => {
    stopFrames?.();
    stopFrames = null;
    resetCache();
    if (!active) return;
    applyFrame(props.getFrame());
    stopFrames = props.subscribeFrame(applyFrame);
  },
  { flush: 'post', immediate: true },
);

onUnmounted(() => {
  stopFrames?.();
  stopFrames = null;
});
</script>

<template>
  <div v-if="active" class="prism-transition-shell" data-prism-transition
    :data-direction="direction" :data-accent-tone="callout.accentTone"
    :style="shellStyle" aria-hidden="true">
    <div class="prism-arena-band">
      <div ref="leftDoorEl" class="prism-door prism-door--left">
        <div class="prism-door-fill"></div>
        <!-- Layered translucent strokes replicate neon edge bloom without feGaussianBlur. -->
        <svg class="prism-door-svg" viewBox="0 0 1090 720" focusable="false">
          <line x1="1088" y1="0" x2="832" y2="720" :stroke="edgeStrokeLeft" stroke-width="26" stroke-opacity="0.14" />
          <line x1="1088" y1="0" x2="832" y2="720" :stroke="edgeStrokeLeft" stroke-width="13" stroke-opacity="0.3" />
          <line x1="1088" y1="0" x2="832" y2="720" :stroke="edgeStrokeLeft" stroke-width="5" />
          <line x1="1088" y1="0" x2="832" y2="720" stroke="#ffffff" stroke-width="1.5" stroke-opacity="0.72" />
          <line x1="1076" y1="0" x2="820" y2="720" stroke="rgba(255,255,255,0.22)" stroke-width="1.5" />
        </svg>
      </div>

      <div ref="rightDoorEl" class="prism-door prism-door--right">
        <div class="prism-door-fill"></div>
        <svg class="prism-door-svg" viewBox="0 0 1090 720" focusable="false">
          <line x1="258" y1="0" x2="2" y2="720" :stroke="edgeStrokeRight" stroke-width="26" stroke-opacity="0.14" />
          <line x1="258" y1="0" x2="2" y2="720" :stroke="edgeStrokeRight" stroke-width="13" stroke-opacity="0.3" />
          <line x1="258" y1="0" x2="2" y2="720" :stroke="edgeStrokeRight" stroke-width="5" />
          <line x1="258" y1="0" x2="2" y2="720" stroke="#ffffff" stroke-width="1.5" stroke-opacity="0.72" />
          <line x1="270" y1="0" x2="14" y2="720" stroke="rgba(255,255,255,0.22)" stroke-width="1.5" />
        </svg>
      </div>

      <div ref="beamEl" class="prism-beam"></div>

      <div v-if="showMapCallout" ref="enterStageEl" class="prism-center-stage">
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

      <div v-if="showReturnBrand" ref="returnBrandEl" class="prism-return-mark">
        <div class="prism-return-diamond"></div>
        <template v-if="brand?.custom">
          <img v-if="brand.logoMode === 'image' && brand.logoUrl" class="prism-return-logo prism-return-logo--custom" :src="brand.logoUrl" alt="" decoding="async" />
          <span v-else-if="brand.logoMode !== 'hidden' && brand.title" class="prism-return-title">{{ brand.title }}</span>
        </template>
        <img v-else class="prism-return-logo" :src="oclrLogo" alt="" width="96" height="30" decoding="async" />
      </div>
    </div>
  </div>
</template>
