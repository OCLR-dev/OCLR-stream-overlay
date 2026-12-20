<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MapInfoSource } from '../mapInfo';
import MapArtwork from './MapArtwork.vue';
import { mapParameterDisplay, type TestMapMetadata } from '../mapParameters';
import { starRatingDisplay } from '../mapStats';
import { MAP_METADATA_RETRY_MS, mapFileMetadata, poolMetadata } from '../mapMetadata';
import { modColor, modColorStyle } from '../modColors';
import { displaySlotLabel } from '../poolDisplay';

const props = defineProps<{ source: MapInfoSource }>();
const view = computed(() => props.source);
const state = computed(() => ({ exTeam: props.source.exTeam || 'none' }));
const mapLabel = computed(() => view.value.shared
  ? displaySlotLabel(view.value.currentMap, view.value.pool) || '—'
  : view.value.mod);
const mapMod = computed(() => view.value.shared ? view.value.currentMap?.mod : view.value.mod);
const showcaseMetadata = ref<TestMapMetadata | null>(null);
const metadata = computed(() => {
  const map = view.value.currentMap;
  if (!map || map.beatmapId === null) return null;
  if (view.value.parameterMode === 'official') return poolMetadata(map);
  return showcaseMetadata.value?.beatmapId === map.beatmapId ? showcaseMetadata.value : null;
});
const mapDifficulty = computed(() => view.value.currentMap?.difficulty?.trim() || metadata.value?.difficulty?.trim());
const mapArtist = computed(() => view.value.currentMap?.artist?.trim() || metadata.value?.artist?.trim() || '');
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
  if (!view.value.shared) return '艺术家 · [难度]';
  const parts: string[] = [];
  if (mapArtist.value) parts.push(mapArtist.value);
  if (mapDifficulty.value) parts.push(`[${mapDifficulty.value}]`);
  return parts.join(' · ') || '—';
});
const isTbDecider = computed(() => mapMod.value === 'TB' && !view.value.warmup);
const effectivePickTeam = computed(() => (view.value.warmup ? null : view.value.pickTeam || null));
const slotEyebrow = computed(() => {
  if (view.value.warmup) return 'WARM-UP';
  if (isTbDecider.value) return 'DECIDER';
  if (effectivePickTeam.value === 'a') return 'RED PICK';
  if (effectivePickTeam.value === 'b') return 'BLUE PICK';
  return 'SLOT';
});
const mapKicker = computed(() => {
  if (view.value.warmup) return 'WARM-UP // 热身模式';
  if (isTbDecider.value) return 'TIEBREAKER · 决胜图';
  if (effectivePickTeam.value === 'a') {
    return view.value.pickTeamName ? `◀ RED PICK · ${view.value.pickTeamName}` : '◀ RED TEAM PICK · 红队选图';
  }
  if (effectivePickTeam.value === 'b') {
    return view.value.pickTeamName ? `BLUE PICK · ${view.value.pickTeamName} ▶` : 'BLUE TEAM PICK · 蓝队选图 ▶';
  }
  return 'NOW PLAYING // CURRENT BEATMAP';
});
const pickBadge = computed(() => {
  if (view.value.warmup) return null;
  if (isTbDecider.value) return { kind: 'tb' as const, top: 'DECIDER', team: 'TB', sub: '决胜图' };
  if (effectivePickTeam.value === 'a') return { kind: 'a' as const, top: 'PICK', team: 'RED', sub: '红队选图' };
  if (effectivePickTeam.value === 'b') return { kind: 'b' as const, top: 'PICK', team: 'BLUE', sub: '蓝队选图' };
  return null;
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
const isBlackInk = (color: string | null | undefined) => {
  const hex = (color || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return false;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 48;
};
const slotShadow = computed(() => isBlackInk(modColor(mapMod.value).color) ? 'none' : '0 1px 3px rgba(0,0,0,0.35)');
const parameterRows = computed(() => parameters.value.rows.filter(row => row.label !== '★'));
const telemetryRows = computed(() => {
  const byLabel = new Map(parameterRows.value.map(row => [row.label, row.value]));
  const rows = [
    { key: 'CS', label: 'CS', value: byLabel.get('CS') ?? '—' },
    { key: 'AR', label: 'AR', value: byLabel.get('AR') ?? '—' },
    { key: 'OD', label: 'OD', value: byLabel.get('OD') ?? '—' },
    { key: 'BPM', label: 'BPM', value: byLabel.get('BPM') ?? '—' },
    { key: 'TIME', label: 'LENGTH', value: byLabel.get('TIME') ?? '—' },
  ];
  return rows.map(row => ({
    ...row,
    size: row.value.length >= 9 ? 'xs' : row.value.length >= 6 ? 'sm' : 'md',
  }));
});
</script>

<template>
  <div class="map-row p-map-card" :data-mod="mapMod" :data-pick="effectivePickTeam || 'none'" :data-has-pick="pickBadge ? '1' : '0'" :data-tb-decider="isTbDecider ? '1' : '0'" :style="modColorStyle(mapMod)">
    <div v-if="pickBadge" class="p-map-pick" :data-pick-kind="pickBadge.kind" :aria-label="pickBadge.sub">
      <span class="p-map-pick-kicker">{{ pickBadge.top }}</span>
      <strong class="p-map-pick-team">{{ pickBadge.team }}</strong>
      <small class="p-map-pick-sub">{{ pickBadge.sub }}</small>
    </div>
    <div class="p-map-art">
      <MapArtwork :key="view.currentMap?.setId ?? metadata?.setId ?? undefined" :beatmap-id="view.currentMap?.beatmapId" :source-url="view.artworkUrl" :live="!!view.mapParameters" />
      <div class="map-star-slot p-map-star" :title="`星数 ${star.value}`" :aria-label="`星数 ${star.value}`">
        <span class="map-star-caption" aria-hidden="true">★</span>
        <b>{{ star.value }}</b>
      </div>
    </div>

    <div class="current-map p-map-body">
      <div class="p-map-kicker">
        <span class="p-map-kicker-badge" :data-pick-kind="pickBadge?.kind || 'none'">{{ mapKicker }}</span>
        <span v-if="view.ex" class="map-chip" data-map-ex data-format="ex" :data-ex-team="state.exTeam" :title="view.exTitle || view.exLabel" :aria-label="view.exTitle || view.exLabel">{{ view.exLabel }}</span>
      </div>
      <strong :title="mapTitle">{{ mapTitle }}</strong>
      <div class="map-subline">
        <span class="map-sub" :title="mapSubtitle">{{ mapSubtitle }}</span>
      </div>
      <div class="map-params p-map-params" :data-source="parameters.source" aria-label="谱面参数">
        <span v-for="param in parameterRows" :key="param.label" class="p-param" :data-map-param="param.label"><b>{{ param.label }}</b>{{ param.value }}</span>
        <div v-if="view.ex" class="map-status-slot">
          <span class="map-chip" data-map-ex data-format="ex" :data-ex-team="state.exTeam" :title="view.exTitle || view.exLabel" :aria-label="view.exTitle || view.exLabel">{{ view.exLabel }}</span>
        </div>
      </div>
    </div>

    <div class="p-map-telemetry" :data-source="parameters.source" aria-label="谱面详细参数">
      <div v-for="cell in telemetryRows" :key="cell.key" class="p-tel-cell" :data-map-param="cell.key" :data-value-size="cell.size">
        <small>{{ cell.label }}</small>
        <b :title="cell.value">{{ cell.value }}</b>
      </div>
    </div>

    <div class="map-slot p-map-slot" :style="{ '--slot-shadow': slotShadow }">
      <span>{{ slotEyebrow }}</span>
      <b :title="mapLabel">{{ mapLabel }}</b>
    </div>
  </div>
</template>
