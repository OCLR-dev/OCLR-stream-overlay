<script setup lang="ts">
import { computed } from 'vue';
import { useOverlay } from '../useOverlay';
import oclrLogo from '../assets/oclr-logo-white.svg';

const { displayedScene, view } = useOverlay();

const showBrandGroup = computed(() => !view.value.isCustom || view.value.logoMode !== 'hidden');

const brandText = computed(() => (view.value.brand || view.value.title || 'TOURNAMENT').trim());

const brandInitials = computed(() => {
  const words = brandText.value
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) return (`${[...words[0]!][0] ?? ''}${[...words[1]!][0] ?? ''}`).toUpperCase();
  return [...brandText.value.replace(/\s+/g, '')].slice(0, 2).join('').toUpperCase() || 'OS';
});

const stageMetaLine = computed(() => {
  if (view.value.warmup) return 'WARM-UP';
  return view.value.meta.label?.trim() || 'MATCH BROADCAST';
});

const centerTagLabel = computed(() => {
  const scene = displayedScene.value;
  if (scene === 'playing') {
    return view.value.warmup ? 'WARM-UP · LIVE' : 'LIVE MATCH';
  }
  if (scene === 'mappool') return 'MAPPOOL';
  if (scene === 'waiting') return 'WAITING';
  if (scene === 'roll') return 'ROLL';
  if (scene === 'pause') return 'MATCH PAUSED';
  if (view.value.drawnExhibition) return 'EXHIBITION DRAW';
  if (view.value.winnerTeam && view.value.isChampionship) return 'CHAMPION';
  if (view.value.winnerTeam) return 'WINNER';
  return 'MATCH RESULT';
});
</script>

<template>
  <header class="p-masthead" :data-warmup="view.warmup ? 'true' : undefined" aria-label="赛事顶栏信息">
    <div class="p-brand">
      <div v-if="showBrandGroup" class="p-logo-group">
        <template v-if="view.isCustom">
          <span v-if="view.logoMode === 'image' && view.logoUrl" class="p-brand-logo-plate">
            <img class="p-brand-logo-img" :src="view.logoUrl" :alt="brandText" decoding="async" />
          </span>
          <template v-else>
            <span class="p-brand-mark" aria-hidden="true">{{ brandInitials }}</span>
            <strong class="p-brand-title" :title="brandText">{{ brandText }}</strong>
          </template>
        </template>
        <img v-else class="p-brand-oclr-logo" :src="oclrLogo" alt="OCLR" width="112" height="35" />
      </div>
      <i v-if="showBrandGroup" class="p-brand-div" aria-hidden="true"></i>
      <span class="p-brand-stage" data-stage-label :title="stageMetaLine">{{ stageMetaLine }}</span>
    </div>

    <div class="p-center-tag" :data-scene-tag="displayedScene">
      <Transition name="masthead-tag">
        <span :key="centerTagLabel" class="p-center-tag-inner">
          <i aria-hidden="true"></i>
          <span>{{ centerTagLabel }}</span>
        </span>
      </Transition>
    </div>

    <div class="p-meta-right" :aria-hidden="!view.ldcActive">
      <span v-if="view.ldcActive" class="p-ldc-masthead-tag" :data-pending="view.ldcPendingTotal ? '1' : '0'"
        :title="view.ldcCalculation?.reason || 'LDC S2 V3.1 贡献计分'">
        {{ view.ldcPendingTotal ? 'LDC V3.1 · 待核对' : view.ldcEstimated ? 'LDC V3.1 · 预估' : 'LDC V3.1' }}
      </span>
    </div>
  </header>
</template>
