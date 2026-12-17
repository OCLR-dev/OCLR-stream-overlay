<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useShowcase } from '../showcase';
import { useCanvasFit } from '../useOverlay';
import { MAP_METADATA_RETRY_MS, mapFileMetadata } from '../mapMetadata';
import type { TestMapMetadata } from '../mapParameters';
import ShowcaseCover from './ShowcaseCover.vue';
import '../showcase.css';

// Read-only output above OBS's replay and chat sources. Playback decisions and
// completed-map progress come from the server, including across page reloads.
const { snapshot, connection } = useShowcase();
const { stage, scale } = useCanvasFit();
const covered = computed(() => connection.value !== 'synced' || snapshot.value?.transition?.covered !== false);
const metadata = ref<TestMapMetadata | null>(null);
const nextMap = computed(() => {
  const s = snapshot.value;
  return connection.value === 'synced' && s?.matchedId && s.currentMap && (s.currentMap.checksum || String(s.currentMap.beatmapId)) !== s.transition?.lastMap ? s.currentMap : null;
});
watch([() => nextMap.value?.beatmapId, () => !!snapshot.value?.websitePool], ([id, website], _, cleanup) => {
  metadata.value = null;
  if (!id || website) return;
  let active = true;
  let retry: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { active = false; clearTimeout(retry); });
  const load = async () => {
    const value = await mapFileMetadata(id);
    if (!active) return;
    metadata.value = value;
    if (!value) retry = setTimeout(() => { void load(); }, MAP_METADATA_RETRY_MS);
  };
  void load();
}, { immediate: true });
const next = computed(() => nextMap.value ? { ...nextMap.value,
  title: nextMap.value.title || metadata.value?.title || '',
  artist: nextMap.value.artist || metadata.value?.artist || '',
  difficulty: nextMap.value.difficulty || metadata.value?.difficulty || '' } : null);
const artwork = computed(() => !next.value ? null : next.value.checksum
  ? `/api/beatmaps/local-${next.value.checksum}/local-background` : snapshot.value?.websiteArtwork !== undefined
  ? snapshot.value.websiteArtwork : `/api/beatmaps/${next.value.beatmapId}/background`);
watch(() => [snapshot.value?.brand?.custom, snapshot.value?.brand?.title], ([custom, title]) => {
  document.title = custom ? `${title || '自定义赛事'} · Showcase 过场` : 'OCLR · Showcase 过场';
}, { immediate: true });
onMounted(() => { document.body.classList.add('is-showcase-cover'); });
onUnmounted(() => document.body.classList.remove('is-showcase-cover'));
</script>

<template>
  <main ref="stage" class="showcase-cover-output" aria-label="Showcase 过场输出">
    <div class="broadcast-canvas" :style="{ transform: `scale(${scale})` }" data-showcase-cover-output>
      <ShowcaseCover :covered="covered" :instant="connection !== 'synced' || snapshot?.transition?.instant !== false"
        :next="next" :current-id="snapshot?.matchedId" :artwork-url="artwork" :pool="snapshot?.pool || []" :shown="snapshot?.transition?.shown || []"
        :stage-label="snapshot?.stageLabel || ''" :brand="snapshot?.brand || null" />
    </div>
  </main>
</template>

<style>
body.is-showcase-cover { background: transparent; }
.showcase-cover-output { position: fixed; inset: 0; overflow: hidden; background: transparent; }
.showcase-cover-output .broadcast-canvas { background: transparent; }
</style>
