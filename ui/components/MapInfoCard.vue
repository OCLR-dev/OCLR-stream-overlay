<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MapInfoSource } from '../mapInfo';
import MapArtwork from './MapArtwork.vue';
import { mapParameterDisplay, type TestMapMetadata } from '../mapParameters';
import { starRatingDisplay } from '../mapStats';
import { MAP_METADATA_RETRY_MS, mapFileMetadata, poolMetadata } from '../mapMetadata';
import { modColor, modColorStyle } from '../modColors';
const props = defineProps<{ source: MapInfoSource }>();
const view = computed(() => props.source);
const state = computed(() => ({ exTeam: props.source.exTeam || 'none' }));
const mapLabel = computed(() => view.value.shared ? view.value.currentMap?.label || '—' : view.value.mod);
const mapMod = computed(() => view.value.shared ? view.value.currentMap?.mod : view.value.mod);
const showcaseMetadata = ref<TestMapMetadata | null>(null);
const metadata = computed(() => {
  const map = view.value.currentMap;
  if (!map || map.beatmapId === null) return null;
  if (view.value.parameterMode === 'official') return poolMetadata(map);
  return showcaseMetadata.value?.beatmapId === map.beatmapId ? showcaseMetadata.value : null;
});
const mapDifficulty = computed(() => view.value.currentMap?.difficulty?.trim() || metadata.value?.difficulty?.trim());
const mapTitle = computed(() => {
  if (!view.value.shared) return '谱面标题占位';
  const map = view.value.currentMap;
  const title = map?.title || metadata.value?.title || '';
  const difficulty = mapDifficulty.value;
  const marker = difficulty ? `[${difficulty}]` : '';
  const index = marker ? title.indexOf(marker) : -1;
  const songTitle = index < 0 ? title : [
    title.slice(0, index).trimEnd(), title.slice(index + marker.length).trimStart(),
  ].filter(Boolean).join(' ');
  return songTitle || map?.label || view.value.emptyTitle || '尚未准备谱面';
});
const mapSubtitle = computed(() => {
  if (!view.value.shared) return '难度';
  const map = view.value.currentMap;
  return mapDifficulty.value || map?.artist || metadata.value?.artist || '—';
});
watch(() => view.value.metadataEnabled && view.value.currentMap?.beatmapId, (id, _, cleanup) => {
  showcaseMetadata.value = null;
  if (!id) return;
  let active = true;
  let retry: ReturnType<typeof setTimeout>;
  cleanup(() => { active = false; clearTimeout(retry); });
  const load = async () => {
    const value = await mapFileMetadata(id);
    if (!active) return;
    showcaseMetadata.value = value;
    if (!value) retry = setTimeout(load, MAP_METADATA_RETRY_MS);
  };
  void load();
}, { immediate: true });
const parameters = computed(() => mapParameterDisplay(view.value.currentMap?.beatmapId ?? null, view.value.parameterMode, view.value.mapParameters, metadata.value, view.value.currentMap?.mod || null, view.value.currentMap?.checksum));
const star = computed(() => starRatingDisplay(parameters.value.stars));
// Black ink needs no shadow: it would only muddy the text. The star and the
// pool-position block both inherit their ink from the middleware colours.
const isBlackInk = (color: string | null | undefined) => {
  const hex = (color || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return false;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 48;
};
const starShadow = computed(() => isBlackInk(star.value.ink) ? 'none' : '0 2px 5px #000000b3');
const slotShadow = computed(() => isBlackInk(modColor(mapMod.value).color) ? 'none' : '0 2px 5px #000000b3');
// The big star block already owns the rating, so the parameter row omits ★.
const parameterRows = computed(() => parameters.value.rows.filter(row => row.label !== '★'));
</script>

<template>
  <div class="map-row" :data-mod="mapMod" :data-pick="view.pickTeam || 'none'" :style="modColorStyle(mapMod)">
    <MapArtwork :key="view.currentMap?.setId ?? metadata?.setId ?? undefined" :beatmap-id="view.currentMap?.beatmapId" :source-url="view.artworkUrl" :fallback-url="view.artworkFallbackUrl" :live="!!view.mapParameters" />
    <div class="map-star-slot" :style="{ '--star-bg': star.color || undefined, '--star-ink': star.ink, '--slot-shadow': starShadow }" :title="`星数 ${star.value}`" :aria-label="`星数 ${star.value}`">
      <span class="map-star-caption" aria-hidden="true">星数 ★</span>
      <b>{{ star.value }}</b>
    </div>
    <div class="current-map">
      <strong :title="mapTitle">{{ mapTitle }}</strong>
      <div class="map-subline">
        <span class="map-sub" :title="mapSubtitle">{{ mapSubtitle }}</span>
      </div>
    </div>
    <div class="map-params" :data-source="parameters.source" aria-label="谱面参数">
      <span v-for="param in parameterRows" :key="param.label" :data-map-param="param.label"><b>{{ param.label }}</b> {{ param.value }}</span>
      <div v-if="view.ex" class="map-status-slot">
        <span class="map-chip" data-map-ex data-format="ex" :data-ex-team="state.exTeam" :title="view.exTitle || view.exLabel" :aria-label="view.exTitle || view.exLabel">{{ view.exLabel }}</span>
      </div>
    </div>
    <div class="map-slot" :style="{ '--slot-shadow': slotShadow }">
      <span>所属图池位置</span>
      <b :title="mapLabel">{{ mapLabel }}</b>
    </div>
  </div>
</template>
