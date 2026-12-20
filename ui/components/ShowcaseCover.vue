<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import type { DisplayMap } from '../mapInfo';
import type { ShowcaseBrand } from '../showcase';
import { modColorStyle } from '../modColors';
import { broadcastAccentVars } from '../consoleAccent';
import {
  COVER_BAND_COUNT, COVER_TIMING,
  coverEnterTotal, coverLeaveTotal, progressChips, titleWeight, type CoverStage,
} from '../showcaseCover';
import seasonLogo from '../assets/oclr-s11-logo-white.svg';
import '../showcase-cover.css';

// Full-frame Paper & Ink curtain for the Showcase transition scene.
// Stage title and bottom-left logo keep pixel-identical Showcase anchor positions
// so the xuan-paper panels sweep cleanly underneath them.
const props = withDefaults(defineProps<{
  covered: boolean;
  instant?: boolean;
  next: DisplayMap | null;
  currentId?: string | null;
  artworkUrl?: string | null;
  pool: DisplayMap[];
  shown: readonly string[];
  stageLabel?: string;
  brand?: ShowcaseBrand | null;
  reduced?: boolean;
  slow?: number;
  seek?: { stage: 'entering' | 'leaving'; ms: number } | null;
}>(), { instant: false, currentId: null, artworkUrl: null, stageLabel: '', brand: null, reduced: false, slow: 1, seek: null });
const emit = defineEmits<{ stage: [stage: CoverStage] }>();

const mediaReduced = ref(false);
let media: MediaQueryList | undefined;
const onMedia = () => { mediaReduced.value = !!media?.matches; };
const reducedMotion = computed(() => props.reduced || mediaReduced.value);

const stage = ref<CoverStage>(props.covered ? 'holding' : 'hidden');
const instantNow = ref(props.covered);
let timer: ReturnType<typeof setTimeout> | undefined;
const scaled = (ms: number) => (reducedMotion.value ? COVER_TIMING.reduced : ms) * props.slow;

function setStage(value: CoverStage) {
  if (stage.value === value) return;
  stage.value = value;
  emit('stage', value);
}
function cut() {
  clearTimeout(timer);
  instantNow.value = true;
  setStage('holding');
}
watch(() => [props.covered, props.instant] as const, ([covered, instant]) => {
  if (covered) {
    if (instant || stage.value === 'leaving') { if (stage.value !== 'holding') cut(); return; }
    if (stage.value !== 'hidden') return;
    clearTimeout(timer);
    instantNow.value = false;
    setStage('entering');
    timer = setTimeout(() => setStage('holding'), scaled(coverEnterTotal));
  } else {
    if (stage.value === 'hidden' || stage.value === 'leaving') return;
    clearTimeout(timer);
    instantNow.value = false;
    setStage('leaving');
    timer = setTimeout(() => setStage('hidden'), scaled(coverLeaveTotal));
  }
});

const shownStage = computed<CoverStage>(() => props.seek?.stage ?? stage.value);
const bandWidth = Math.ceil(1920 / COVER_BAND_COUNT);
const bands = Array.from({ length: COVER_BAND_COUNT }, (_, index) => ({ index, left: index * bandWidth }));

const shownSet = computed(() => new Set(props.shown));
const progressId = computed(() => props.next?.id ?? props.currentId ?? props.shown.at(-1) ?? null);
const progressIndex = computed(() => Math.max(0, props.pool.findIndex(entry => entry.id === progressId.value)));
const chips = computed(() => progressChips(props.pool, shownSet.value, props.next?.id ?? null));
const progressKey = computed(() => JSON.stringify(props.pool.map(entry => entry.id)));
const doneCount = computed(() => props.pool.filter(entry => shownSet.value.has(entry.id)).length);
const chipWidth = 112;
const chipGap = 14;
const pad = (value: number) => String(value).padStart(2, '0');

const artLoaded = ref(false);
const artFailed = ref(false);
watch(() => props.artworkUrl, () => { artLoaded.value = false; artFailed.value = false; });
const hasArt = computed(() => !!props.artworkUrl && !artFailed.value);

const showStreamChat = computed(() => (props.brand?.custom ? props.brand.showStreamChat === true : true));
const accentColor = computed(() => props.brand?.accentColor || '#d9483b');

const rootStyle = computed(() => ({
  ...broadcastAccentVars(accentColor.value),
  '--cover-slow': props.seek ? 1 : props.slow,
  '--cover-seek': `${props.seek?.ms ?? 0}ms`,
  '--chip-w': `${chipWidth}px`,
  '--chip-gap': `${chipGap}px`,
  '--progress-x': `${(3 - progressIndex.value) * (chipWidth + chipGap)}px`,
}));

onMounted(() => {
  media = matchMedia('(prefers-reduced-motion: reduce)');
  onMedia();
  media.addEventListener('change', onMedia);
});
onUnmounted(() => { clearTimeout(timer); media?.removeEventListener('change', onMedia); });
</script>

<template>
  <div class="showcase-cover" :data-stage="shownStage"
    :data-stream-chat="showStreamChat ? '1' : '0'"
    :class="{ 'is-instant': instantNow && !seek, 'is-reduced': reducedMotion, 'is-seeking': !!seek }"
    :style="rootStyle" :aria-hidden="shownStage === 'hidden' ? 'true' : undefined" aria-label="换图过场">
    <div class="cover-base"></div>
    <div class="cover-bands">
      <i v-for="band in bands" :key="band.index" class="cover-band"
        :class="{ 'cover-band--even': band.index % 2 === 1 }"
        :style="{ left: `${band.left}px`, width: `${bandWidth}px`, '--i': band.index }"></i>
    </div>
    <div class="cover-texture" aria-hidden="true"></div>
    <div class="cover-content">
      <div class="cover-feature">
        <Transition name="cover-swap">
          <section v-if="next" :key="next.id" class="cover-next" :data-mod="next.mod" :style="modColorStyle(next.mod)">
            <div class="cover-art" :data-art="hasArt && artLoaded ? 'image' : 'slot'">
              <img v-if="hasArt" :src="artworkUrl!" alt="" decoding="async" @load="artLoaded = true" @error="artFailed = true">
              <b class="cover-art-stamp" aria-hidden="true">{{ next.label }}</b>
            </div>
            <div class="cover-meta">
              <span class="cover-kicker">SHOWCASE TRANSITION // NEXT MAP</span>
              <h2 class="cover-title" :data-long="titleWeight(next.title) > 40 || undefined">{{ next.title || `谱面 #${next.beatmapId}` }}</h2>
              <p v-if="next.artist" class="cover-artist">{{ next.artist }}</p>
              <p v-if="next.difficulty" class="cover-difficulty">[{{ next.difficulty }}]</p>
            </div>
          </section>
          <section v-else key="brand" class="cover-brand">
            <strong>MAPPOOL</strong>
            <span class="cover-kicker cover-kicker--center">SHOWCASE</span>
          </section>
        </Transition>
      </div>
      <div v-if="pool.length" class="cover-progress" :aria-label="`图池演示进度 ${doneCount} / ${pool.length}`">
        <header>
          <span class="cover-kicker">PROGRESS</span>
          <b><em>{{ pad(doneCount) }}</em> / {{ pad(pool.length) }}</b>
        </header>
        <div class="cover-progress-viewport">
          <ol :key="progressKey" class="cover-progress-track">
            <li v-for="(chip, index) in chips" :key="chip.entry.id" class="cover-chip" :data-state="chip.state" :data-mod="chip.entry.mod"
              :data-current="chip.entry.id === progressId || undefined" :aria-current="chip.entry.id === progressId ? 'step' : undefined"
              :aria-hidden="Math.abs(index - progressIndex) > 3 || undefined"
              :style="modColorStyle(chip.entry.mod)" :title="chip.entry.label">{{ chip.entry.label }}</li>
          </ol>
        </div>
      </div>
    </div>
    <!-- Pixel-identical Showcase anchors so the paper curtain sweeps beneath them. -->
    <div class="cover-anchors">
      <header v-if="stageLabel" class="showcase-stage-title" :title="stageLabel">
        <span>MAPPOOL SHOWCASE</span>
        <strong>{{ stageLabel }}</strong>
      </header>
      <div class="showcase-footer cover-anchor-footer">
        <div class="showcase-logo" :data-logo-mode="brand?.logoMode || 'image'">
          <template v-if="brand?.custom">
            <img v-if="brand.logoMode === 'image' && brand.logoUrl" class="showcase-custom-logo" :src="brand.logoUrl" :alt="brand.title || '赛事 Logo'" decoding="async">
            <div v-else-if="brand.logoMode !== 'hidden' && brand.title" class="showcase-brand-stack">
              <strong class="showcase-custom-title" :title="brand.title">{{ brand.title }}</strong>
              <span class="showcase-brand-sub">MAPPOOL SHOWCASE</span>
            </div>
            <div v-else class="showcase-brand-stack">
              <span class="showcase-brand-sub">MAPPOOL SHOWCASE</span>
            </div>
          </template>
          <img v-else :src="seasonLogo" width="690" height="240" alt="OCLR S11 比赛 Logo" decoding="async">
        </div>
      </div>
    </div>
  </div>
</template>
