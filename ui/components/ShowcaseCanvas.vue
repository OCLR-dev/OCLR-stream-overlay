<script setup lang="ts">
import { computed } from 'vue';
import { useCanvasFit } from '../useOverlay';
import { broadcastAccentVars } from '../consoleAccent';
import type { ShowcaseSnapshot } from '../showcase';
import type { MapInfoSource } from '../mapInfo';
import MapInfoCard from './MapInfoCard.vue';
import ChatBox from './ChatBox.vue';
import ShowcaseAmbient from './ShowcaseAmbient.vue';
import seasonLogo from '../assets/oclr-s11-logo-white.svg';

const props = defineProps<{
  snapshot: ShowcaseSnapshot | null;
  source: MapInfoSource;
  preview?: boolean;
}>();

const { stage, scale } = useCanvasFit();

const showStreamChat = computed(() =>
  props.snapshot?.brand?.custom ? props.snapshot.brand.showStreamChat === true : true
);
const accentColor = computed(() => props.snapshot?.brand?.accentColor || '#d9483b');
const canvasStyle = computed(() => ({
  transform: `scale(${scale.value})`,
  ...broadcastAccentVars(accentColor.value),
}));
</script>

<template>
  <component :is="preview ? 'div' : 'main'" :class="preview ? 'showcase-preview-stage' : 'canvas-stage'" ref="stage" :aria-label="preview ? undefined : 'Showcase 画面预览'">
    <div class="canvas-sizer" :style="{ width: `${1920 * scale}px`, height: `${1080 * scale}px` }">
      <div class="broadcast-canvas showcase-canvas" :style="canvasStyle"
        :data-stream-chat="showStreamChat ? '1' : '0'"
        :aria-label="preview ? undefined : '1920×1080 图池 Showcase 播出画布'"
        :data-showcase-canvas="preview ? undefined : ''">
        <div class="showcase-stage-ambient" aria-hidden="true">
          <ShowcaseAmbient />
        </div>
        <header v-if="snapshot?.stageLabel" class="showcase-stage-title" :data-showcase-stage="preview ? undefined : ''" :title="snapshot.stageLabel">
          <span>MAPPOOL SHOWCASE</span>
          <strong>{{ snapshot.stageLabel }}</strong>
        </header>
        <div class="showcase-replay-area" :data-showcase-capture="preview ? undefined : ''"
          :aria-label="preview ? undefined : '中央回放可用区域 1600×800，位置 160,100；osu! 保持原比例居中'"></div>
        <footer class="showcase-footer">
          <div class="showcase-logo" :data-logo-mode="snapshot?.brand?.logoMode || 'image'">
            <template v-if="snapshot?.brand?.custom">
              <img v-if="snapshot.brand.logoMode === 'image' && snapshot.brand.logoUrl" class="showcase-custom-logo" :src="snapshot.brand.logoUrl" :alt="snapshot.brand.title || '赛事 Logo'" decoding="async">
              <div v-else-if="snapshot.brand.logoMode !== 'hidden' && snapshot.brand.title" class="showcase-brand-stack">
                <strong class="showcase-custom-title" :title="snapshot.brand.title">{{ snapshot.brand.title }}</strong>
                <span class="showcase-brand-sub">MAPPOOL SHOWCASE</span>
              </div>
              <div v-else class="showcase-brand-stack">
                <span class="showcase-brand-sub">MAPPOOL SHOWCASE</span>
              </div>
            </template>
            <img v-else :src="seasonLogo" width="690" height="240" alt="OCLR S11 比赛 Logo" decoding="async">
          </div>
          <MapInfoCard :source="source" />
          <ChatBox v-if="showStreamChat" source="stream" compact />
        </footer>
      </div>
    </div>
  </component>
</template>
