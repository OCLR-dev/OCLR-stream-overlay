<script setup lang="ts">
import { computed } from 'vue';
import { useOverlay } from '../useOverlay';
import { displaySlotLabel } from '../poolDisplay';
import oclrLogo from '../assets/oclr-logo-white.svg';

const { state, displayedScene, view } = useOverlay();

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
  if (view.value.warmup) return 'WARM-UP · 热身模式';
  const parts: string[] = [];
  const label = view.value.meta.label?.trim();
  const format = view.value.meta.format?.trim();
  if (label) parts.push(label);
  if (format && (!label || !label.includes(format))) parts.push(format);
  if (view.value.meta.target > 0) parts.push(`FIRST TO ${view.value.meta.target}`);
  return parts.join(' · ') || 'MATCH BROADCAST';
});

const padRound = computed(() => String(view.value.roundNumber).padStart(2, '0'));

const centerTagLabel = computed(() => {
  const scene = displayedScene.value;
  if (scene === 'playing') {
    if (view.value.warmup) return 'WARM-UP · LIVE';
    const slot = view.value.shared
      ? displaySlotLabel(view.value.currentMap, view.value.pool)
      : (view.value.mod || '');
    return slot && slot !== '—'
      ? `LIVE MATCH · MAP ${padRound.value} / ${slot}`
      : `LIVE MATCH · MAP ${padRound.value}`;
  }
  if (scene === 'mappool') return 'MAPPOOL';
  if (scene === 'waiting') return 'PRE-MATCH WAITING';
  if (scene === 'roll') return 'ROLL · 先手裁定';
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
      <i aria-hidden="true"></i>
      <span>{{ centerTagLabel }}</span>
    </div>

    <div class="p-meta-right">
      <span class="p-pill">{{ state.mode }} · {{ view.banCount }} BAN</span>
      <span v-if="view.exEnabled" class="p-pill p-pill--ex" :data-ex-active="view.ex ? '1' : '0'">
        {{ view.ex ? view.exLabel : 'EX RULE ON' }}
      </span>
      <span v-if="view.fmEzMultiplier > 1" class="p-pill p-pill--ez">FM EZ {{ view.fmEzMultiplier }}×</span>
      <span class="p-round-label">{{ view.warmup ? 'WARM-UP' : `ROUND ${padRound}` }}</span>
    </div>
  </header>
</template>
