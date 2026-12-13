<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { useShowcase } from '../showcase';
import type { MapInfoSource } from '../mapInfo';
import ShowcaseCanvas from './ShowcaseCanvas.vue';
import ShowcaseConsole from './ShowcaseConsole.vue';
import '../showcase.css';

const clean = new URLSearchParams(location.search).get('clean') === '1';
const { snapshot, connection, busy, error, command } = useShowcase();

const source = computed<MapInfoSource>(() => {
  const state = connection.value === 'synced' ? snapshot.value : null;
  const currentMap = state?.currentMap || null;
  const websiteArtwork = state?.websiteArtwork;
  return {
    shared: true,
    emptyTitle: '等待客户端谱面',
    currentMap,
    metadataEnabled: !!state?.matchedId && !state.websitePool,
    artworkUrl: currentMap?.checksum ? `/api/beatmaps/local-${currentMap.checksum}/local-background`
      : websiteArtwork !== undefined && currentMap ? `/api/beatmaps/${currentMap.beatmapId}/local-background` : websiteArtwork,
    artworkFallbackUrl: websiteArtwork,
    parameterMode: 'tosu',
    mapParameters: state?.mapParameters || null,
  };
});

const playbackStatus = computed(() => {
  if (connection.value !== 'synced') return '正在连接本机 Showcase…';
  const s = snapshot.value;
  if (!s) return '等待客户端谱面';
  if (s.sourceStatus === 'matched') return `正在演示 ${s.currentMap?.label} · ${s.currentMap?.title || '曲名待补充'}`;
  return {
    unavailable: '等待 osu! 普通客户端数据',
    tourney: 'tosu 正在读取 osu!Tourney。请关闭 Tourney，再打开 osu!Stable。',
    'no-map': '客户端尚未提供有效谱面',
    'no-pool': '已读取当前谱面，请录入图池以匹配 Slot',
    ambiguous: '当前谱面对应多个 Slot，请核对图池列表；播出 Slot 显示 —',
    unmatched: '当前谱面不在图池中，播出 Slot 显示 —',
  }[s.sourceStatus];
});

onMounted(() => {
  document.title = 'OCLR · 图池 Showcase';
  if (clean) document.body.classList.add('is-showcase');
});
onUnmounted(() => {
  if (clean) document.body.classList.remove('is-showcase');
});
</script>

<template>
  <div v-if="clean" class="showcase-app showcase-clean">
    <ShowcaseCanvas :snapshot="snapshot" :source="source" />
  </div>
  <ShowcaseConsole
    v-else
    :snapshot="snapshot"
    :connection="connection"
    :busy="busy"
    :error="error"
    :source="source"
    :playback-status="playbackStatus"
    :command="command"
    :clear-error="() => { error = ''; }"
  />
</template>
