<script setup lang="ts">
import { useCanvasFit } from '../useOverlay';
import type { ShowcaseSnapshot } from '../showcase';
import type { MapInfoSource } from '../mapInfo';
import MapInfoCard from './MapInfoCard.vue';
import ChatBox from './ChatBox.vue';
import SpectrumGrid from './SpectrumGrid.vue';
import ShowcaseAmbient from './ShowcaseAmbient.vue';
import seasonLogo from '../assets/oclr-s11-logo-white.svg';

defineProps<{
  snapshot: ShowcaseSnapshot | null;
  source: MapInfoSource;
  preview?: boolean;
}>();

const { stage, scale } = useCanvasFit();
</script>

<template>
  <component :is="preview ? 'div' : 'main'" :class="preview ? 'showcase-preview-stage' : 'canvas-stage'" ref="stage" :aria-label="preview ? undefined : 'Showcase 画面预览'">
    <div class="canvas-sizer" :style="{ width: `${1920 * scale}px`, height: `${1080 * scale}px` }">
      <div class="broadcast-canvas showcase-canvas" :style="{ transform: `scale(${scale})` }"
        :aria-label="preview ? undefined : '1920×1080 图池 Showcase 播出画布'"
        :data-showcase-canvas="preview ? undefined : ''">
        <div class="showcase-stage-ambient" aria-hidden="true">
          <SpectrumGrid />
          <ShowcaseAmbient />
        </div>
        <div class="showcase-game victory-body" aria-hidden="true"></div>
        <header v-if="snapshot?.stageLabel" class="showcase-stage-title" :data-showcase-stage="preview ? undefined : ''" :title="snapshot.stageLabel">
          <span>STAGE</span>
          <strong>{{ snapshot.stageLabel }}</strong>
        </header>
        <div class="showcase-replay-area" :data-showcase-capture="preview ? undefined : ''"
          :aria-label="preview ? undefined : '中央回放可用区域 1600×800，位置 160,100；osu! 保持原比例居中'"></div>
        <footer class="showcase-footer">
          <div class="showcase-logo">
            <img :src="seasonLogo" width="690" height="240" alt="OCLR S11 比赛 Logo" decoding="async">
          </div>
          <MapInfoCard :source="source" />
          <ChatBox source="stream" compact />
        </footer>
      </div>
    </div>
  </component>
</template>
