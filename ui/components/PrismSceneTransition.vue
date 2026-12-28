<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import type { PrismDirection, PrismFrame } from '../prismTransition';
import { modColor, modColorStyle } from '../modColors';
import { broadcastAccentVars } from '../consoleAccent';
import oclrLogo from '../assets/oclr-logo-white.svg';
import '../prism-transition.css';

export interface PrismMapCallout {
  hasMap: boolean;
  slot: string;
  mod: string | null;
  kicker: string;
  title: string;
  subtitle: string;
  stats?: string[];
  accentTone: 'a' | 'b' | 'tb' | 'neutral';
}

export interface PrismBrand {
  custom: boolean;
  title: string;
  logoMode: 'text' | 'image' | 'hidden';
  logoUrl: string | null;
  accentColor?: string;
}

export interface PrismReturnInfo {
  stageLine: string;
  names: { a: string; b: string };
  flags?: { a: string | null; b: string | null };
  series: { a: number | null; b: number | null };
  warmup: boolean;
  nextPhase: string;
  nextTeam: 'a' | 'b' | null;
  pickFirst?: 'a' | 'b' | null;
  banFirst?: 'a' | 'b' | null;
  exhibition?: boolean;
}

const props = defineProps<{
  active: boolean;
  scale: number;
  direction: PrismDirection;
  callout: PrismMapCallout;
  returnInfo?: PrismReturnInfo | null;
  brand?: PrismBrand | null;
  getFrame: () => PrismFrame;
  subscribeFrame: (listener: (frame: PrismFrame) => void) => () => void;
}>();

const showMapCallout = computed(() => props.direction === 'to-playing' && props.callout.hasMap);
const showRollCard = computed(() => props.direction === 'roll-to-mappool');
const showReturnCard = computed(() => props.direction === 'to-mappool' || (props.direction === 'to-playing' && !props.callout.hasMap));
const rollOrderSlots = computed(() => {
  const info = props.returnInfo;
  if (!info) return [];
  const items: Array<{ key: 'ban' | 'pick'; label: string; team: 'a' | 'b'; name: string }> = [];
  if (!info.exhibition && (info.banFirst === 'a' || info.banFirst === 'b')) {
    items.push({ key: 'ban', label: 'FIRST BAN', team: info.banFirst, name: info.names[info.banFirst] || (info.banFirst === 'a' ? 'RED' : 'BLUE') });
  }
  if (info.pickFirst === 'a' || info.pickFirst === 'b') {
    items.push({ key: 'pick', label: 'FIRST PICK', team: info.pickFirst, name: info.names[info.pickFirst] || (info.pickFirst === 'a' ? 'RED' : 'BLUE') });
  }
  return items;
});

const slotEyebrow = computed(() => {
  if (props.callout.accentTone === 'tb') return 'TIEBREAKER';
  if (props.callout.accentTone === 'a') return 'PICK · RED';
  if (props.callout.accentTone === 'b') return 'PICK · BLUE';
  return 'NEXT MAP';
});

const teamInitial = (name: string | undefined) => {
  const clean = (name || '').trim();
  return Array.from(clean).slice(0, 2).join('').toLocaleUpperCase() || '?';
};

const isBlackInk = (color: string | null | undefined) => {
  const hex = (color || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return false;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 48;
};

const shellStyle = computed(() => {
  const modVars = props.callout.mod ? modColorStyle(props.callout.mod) : {};
  const tone = props.callout.mod ? modColor(props.callout.mod) : null;
  const accentVars = broadcastAccentVars(props.brand?.accentColor);
  const edgeAccent = props.callout.accentTone === 'tb'
    ? '#d97706'
    : props.callout.accentTone === 'a'
      ? '#dc2638'
      : props.callout.accentTone === 'b'
        ? '#1d4ed8'
        : accentVars['--accent-on-light'];
  return {
    transform: `scale(${props.scale})`,
    ...accentVars,
    '--curtain-edge': edgeAccent,
    '--prism-mod-bg': modVars['--mod-bg'] || edgeAccent,
    '--prism-mod-ink': modVars['--mod-ink'] || '#ffffff',
    '--prism-slot-shadow': isBlackInk(tone?.color) ? 'none' : '0 1px 3px rgba(0,0,0,0.3)',
  };
});

const blindEls = ref<HTMLElement[]>([]);
const enterStageEl = ref<HTMLElement | null>(null);
const enterRuleEl = ref<HTMLElement | null>(null);
const returnStageEl = ref<HTMLElement | null>(null);
const approachRingEl = ref<SVGCircleElement | null>(null);

let stopFrames: (() => void) | null = null;
const lastBlindYs = ['', '', '', '', '', ''];
let lastEnterOp = '';
let lastEnterScale = '';
let lastRuleScale = '';
let lastReturnOp = '';
let lastReturnScale = '';
let lastApproachScale = '';

function resetCache() {
  for (let i = 0; i < lastBlindYs.length; i++) lastBlindYs[i] = '';
  lastEnterOp = '';
  lastEnterScale = '';
  lastRuleScale = '';
  lastReturnOp = '';
  lastReturnScale = '';
  lastApproachScale = '';
}

function applyFrame(f: PrismFrame) {
  for (let i = 0; i < f.blindYs.length; i++) {
    const el = blindEls.value[i];
    if (!el) continue;
    const y = f.blindYs[i]!.toFixed(1);
    if (y !== lastBlindYs[i]) {
      lastBlindYs[i] = y;
      el.style.transform = `translate3d(0, ${y}px, 0)`;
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

  if (enterRuleEl.value) {
    const rs = f.holdProgress.toFixed(4);
    if (rs !== lastRuleScale) {
      lastRuleScale = rs;
      enterRuleEl.value.style.transform = `scaleX(${rs})`;
    }
  }

  if (returnStageEl.value) {
    const rawOp = props.direction === 'to-playing' ? f.enterOpacity : f.returnOpacity;
    const rawScale = props.direction === 'to-playing' ? f.enterScale : f.returnScale;
    const ro = rawOp.toFixed(3);
    if (ro !== lastReturnOp) {
      lastReturnOp = ro;
      returnStageEl.value.style.opacity = ro;
    }
    const rs = rawScale.toFixed(4);
    if (rs !== lastReturnScale) {
      lastReturnScale = rs;
      returnStageEl.value.style.transform = `translate3d(0, 0, 0) scale(${rs})`;
    }
  }

  if (approachRingEl.value) {
    const as = f.approachScale.toFixed(4);
    if (as !== lastApproachScale) {
      lastApproachScale = as;
      approachRingEl.value.style.transform = `scale(${as})`;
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
      <!-- 6 Staggered Vertical Xuan-Paper Blinds (y = 76..816) -->
      <div class="p-blinds">
        <div v-for="idx in 6" :key="idx" :ref="el => { if (el) blindEls[idx - 1] = el as HTMLElement; }"
          class="p-blind" :class="{ 'p-blind--even': idx % 2 === 0 }"></div>
      </div>

      <!-- Direction A (Mappool -> Playing, 3500ms hold): Exhibition Callout Plaque -->
      <div v-if="showMapCallout" ref="enterStageEl" class="p-tr-callout p-tr-callout--enter">
        <div class="p-tr-watermark">{{ callout.slot }}</div>
        <div class="p-tr-plaque">
          <div class="p-tr-slot-box">
            <small>{{ slotEyebrow }}</small>
            <b>{{ callout.slot }}</b>
          </div>
          <div class="p-tr-copy">
            <span class="p-tr-kicker">{{ callout.kicker }}</span>
            <strong class="p-tr-title">{{ callout.title }}</strong>
            <span v-if="callout.subtitle" class="p-tr-sub">{{ callout.subtitle }}</span>
            <div v-if="callout.stats?.length" class="p-tr-stats">
              <span v-for="stat in callout.stats" :key="stat">{{ stat }}</span>
            </div>
            <div ref="enterRuleEl" class="p-tr-rule"></div>
          </div>
        </div>
      </div>

      <!-- Direction C (Roll -> Mappool, 1400ms hold): Ceremonial BP Opening Order Plaque -->
      <div v-if="showRollCard" ref="returnStageEl" class="p-tr-callout p-tr-callout--roll">
        <div class="p-tr-osu-bg">
          <svg viewBox="0 0 1240 740" fill="none" focusable="false">
            <path d="M 80 540 C 260 540, 320 200, 620 370 C 920 540, 980 200, 1160 200"
              stroke="rgba(28,25,22,0.065)" stroke-width="58" stroke-linecap="round" />
            <path d="M 80 540 C 260 540, 320 200, 620 370 C 920 540, 980 200, 1160 200"
              stroke="rgba(28,25,22,0.12)" stroke-width="1.5" stroke-dasharray="6 8" />
            <circle ref="approachRingEl" class="p-tr-approach" cx="620" cy="370" r="248" stroke="var(--accent-on-light, var(--accent))" stroke-opacity="0.28" stroke-width="2" stroke-dasharray="10 8" />
            <circle cx="620" cy="370" r="196" stroke="rgba(28,25,22,0.08)" stroke-width="1.5" />
          </svg>
        </div>

        <div class="p-tr-return-card p-tr-roll-card" :data-has-foot="returnInfo?.nextPhase ? '1' : '0'">
          <div class="p-tr-ret-top">
            <span class="p-tr-ret-stage">{{ returnInfo?.stageLine || 'MAPPOOL' }}</span>
            <span class="p-tr-ret-brand">
              <template v-if="brand?.custom">
                <img v-if="brand.logoMode === 'image' && brand.logoUrl" class="p-tr-ret-logo" :src="brand.logoUrl" alt="" decoding="async" />
                <span v-else-if="brand.logoMode !== 'hidden' && brand.title">{{ brand.title }}</span>
              </template>
              <img v-else class="p-tr-ret-logo p-tr-ret-logo--oclr" :src="oclrLogo" alt="" width="72" height="22" decoding="async" />
            </span>
          </div>

          <div v-if="rollOrderSlots.length" class="p-tr-roll-body" :data-cols="rollOrderSlots.length">
            <div v-for="slot in rollOrderSlots" :key="slot.key" class="p-tr-roll-col" :data-team="slot.team">
              <span class="p-tr-roll-kicker">{{ slot.label }}</span>
              <div class="p-tr-roll-team">
                <div class="p-tr-ret-flag">
                  <img v-if="returnInfo?.flags?.[slot.team]" class="p-tr-ret-flag-img" :src="returnInfo.flags[slot.team]!" alt="" decoding="async" />
                  <template v-else>{{ teamInitial(slot.name) }}</template>
                </div>
                <strong class="p-tr-roll-name">{{ slot.name }}</strong>
              </div>
            </div>
          </div>

          <div v-else class="p-tr-ret-main p-tr-roll-fallback">
            <div class="p-tr-ret-team p-tr-ret-team--a">
              <div class="p-tr-ret-id">
                <div class="p-tr-ret-flag">
                  <img v-if="returnInfo?.flags?.a" class="p-tr-ret-flag-img" :src="returnInfo.flags.a" alt="" decoding="async" />
                  <template v-else>{{ teamInitial(returnInfo?.names.a) }}</template>
                </div>
                <div class="p-tr-ret-name">{{ returnInfo?.names.a || 'RED' }}</div>
              </div>
            </div>
            <div class="p-tr-ret-crest">
              <div class="p-tr-ret-circle">VS</div>
            </div>
            <div class="p-tr-ret-team p-tr-ret-team--b">
              <div class="p-tr-ret-id">
                <div class="p-tr-ret-flag">
                  <img v-if="returnInfo?.flags?.b" class="p-tr-ret-flag-img" :src="returnInfo.flags.b" alt="" decoding="async" />
                  <template v-else>{{ teamInitial(returnInfo?.names.b) }}</template>
                </div>
                <div class="p-tr-ret-name">{{ returnInfo?.names.b || 'BLUE' }}</div>
              </div>
            </div>
          </div>

          <div v-if="returnInfo?.nextPhase" class="p-tr-ret-foot">
            <b :data-next-team="returnInfo.nextTeam || undefined">
              <template v-if="returnInfo.nextTeam === 'a'">‹ </template>{{ returnInfo.nextPhase }}<template v-if="returnInfo.nextTeam === 'b'"> ›</template>
            </b>
          </div>

          <div ref="enterRuleEl" class="p-tr-rule"></div>
        </div>
      </div>

      <!-- Direction B (Playing -> Mappool, 3500ms hold): osu! Drafting Motif + Live Series Stamp (NO Slot!) -->
      <div v-if="showReturnCard" ref="returnStageEl" class="p-tr-callout p-tr-callout--return">
        <div class="p-tr-osu-bg">
          <svg viewBox="0 0 1240 740" fill="none" focusable="false">
            <path d="M 80 540 C 260 540, 320 200, 620 370 C 920 540, 980 200, 1160 200"
              stroke="rgba(20,22,26,0.065)" stroke-width="58" stroke-linecap="round" />
            <path d="M 80 540 C 260 540, 320 200, 620 370 C 920 540, 980 200, 1160 200"
              stroke="rgba(20,22,26,0.12)" stroke-width="1.5" stroke-dasharray="6 8" />
            <circle cx="170" cy="512" r="46" stroke="rgba(20,22,26,0.11)" stroke-width="2" />
            <circle cx="170" cy="512" r="34" stroke="rgba(20,22,26,0.08)" stroke-width="1.5" />
            <text x="170" y="520" text-anchor="middle" fill="rgba(20,22,26,0.14)" font-family="Barlow Broadcast" font-weight="800" font-size="26">1</text>
            <circle ref="approachRingEl" class="p-tr-approach" cx="620" cy="370" r="248" stroke="var(--accent-on-light, var(--accent))" stroke-opacity="0.28" stroke-width="2" stroke-dasharray="10 8" />
            <circle cx="620" cy="370" r="196" stroke="rgba(20,22,26,0.08)" stroke-width="1.5" />
            <circle cx="1070" cy="224" r="46" stroke="rgba(20,22,26,0.11)" stroke-width="2" />
            <circle cx="1070" cy="224" r="34" stroke="rgba(20,22,26,0.08)" stroke-width="1.5" />
            <text x="1070" y="232" text-anchor="middle" fill="rgba(20,22,26,0.14)" font-family="Barlow Broadcast" font-weight="800" font-size="26">2</text>
          </svg>
        </div>

        <div class="p-tr-return-card" :data-has-foot="returnInfo?.nextPhase ? '1' : '0'">
          <div class="p-tr-ret-top">
            <span class="p-tr-ret-stage">{{ returnInfo?.stageLine || 'MAPPOOL' }}</span>
            <span class="p-tr-ret-brand">
              <template v-if="brand?.custom">
                <img v-if="brand.logoMode === 'image' && brand.logoUrl" class="p-tr-ret-logo" :src="brand.logoUrl" alt="" decoding="async" />
                <span v-else-if="brand.logoMode !== 'hidden' && brand.title">{{ brand.title }}</span>
              </template>
              <img v-else class="p-tr-ret-logo p-tr-ret-logo--oclr" :src="oclrLogo" alt="" width="72" height="22" decoding="async" />
            </span>
          </div>

          <div class="p-tr-ret-main">
            <div class="p-tr-ret-team p-tr-ret-team--a">
              <div class="p-tr-ret-id">
                <div class="p-tr-ret-flag">
                  <img v-if="returnInfo?.flags?.a" class="p-tr-ret-flag-img" :src="returnInfo.flags.a" alt="" decoding="async" />
                  <template v-else>{{ teamInitial(returnInfo?.names.a) }}</template>
                </div>
                <div class="p-tr-ret-name">{{ returnInfo?.names.a || 'RED' }}</div>
              </div>
              <div class="p-tr-ret-score">{{ returnInfo?.warmup ? '—' : (returnInfo?.series.a ?? '—') }}</div>
            </div>

            <div class="p-tr-ret-crest">
              <div class="p-tr-ret-circle">VS</div>
            </div>

            <div class="p-tr-ret-team p-tr-ret-team--b">
              <div class="p-tr-ret-id">
                <div class="p-tr-ret-flag">
                  <img v-if="returnInfo?.flags?.b" class="p-tr-ret-flag-img" :src="returnInfo.flags.b" alt="" decoding="async" />
                  <template v-else>{{ teamInitial(returnInfo?.names.b) }}</template>
                </div>
                <div class="p-tr-ret-name">{{ returnInfo?.names.b || 'BLUE' }}</div>
              </div>
              <div class="p-tr-ret-score">{{ returnInfo?.warmup ? '—' : (returnInfo?.series.b ?? '—') }}</div>
            </div>
          </div>

          <div v-if="returnInfo?.nextPhase" class="p-tr-ret-foot">
            <b :data-next-team="returnInfo.nextTeam || undefined">
              <template v-if="returnInfo.nextTeam === 'a'">‹ </template>{{ returnInfo.nextPhase }}<template v-if="returnInfo.nextTeam === 'b'"> ›</template>
            </b>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
