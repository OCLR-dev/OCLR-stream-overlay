<script setup lang="ts">
import { computed, onUnmounted, provide, ref, watch } from 'vue';
import { vSceneReveal } from './motion';
import { createOverlay, overlayKey, useCanvasFit } from './useOverlay';
import { sceneLabels } from './model';
import { scoreDifference } from './scoreDifference';
import type { PrismFrame } from './prismTransition';
import ReviewControls from './components/ReviewControls.vue';
import BroadcastHeader from './components/BroadcastHeader.vue';
import BroadcastAmbient from './components/BroadcastAmbient.vue';
import SpectrumGrid from './components/SpectrumGrid.vue';
import LazerRibbonEdge from './components/LazerRibbonEdge.vue';
import ChatPanel from './components/ChatPanel.vue';
import WaitingScene from './components/WaitingScene.vue';
import MappoolScene from './components/MappoolScene.vue';
import ArenaScene from './components/ArenaScene.vue';
import VictoryScene from './components/VictoryScene.vue';
import PauseScene from './components/PauseScene.vue';
import RollScene from './components/RollScene.vue';
import PrismSceneTransition from './components/PrismSceneTransition.vue';

const shared = location.pathname === '/overlay';
const controller = createOverlay(shared);
provide(overlayKey, controller);
const { state, displayedScene, prism, view, motionReady, motionScope } = controller;
const { stage, scale } = useCanvasFit();
const canvasEl = ref<HTMLElement | null>(null);
// Chat mounts once outside the scene stack. Scene changes only toggle its
// visibility, so neither chat surface is re-created or reloaded. Pause keeps
// the same bottom chat and map layout as Playing.
const chatScene = new Set(['waiting', 'roll', 'mappool', 'playing', 'victory', 'pause']);
const chatVisible = computed(() => chatScene.has(displayedScene.value));
const playingScoreBar = computed(() => scoreDifference(view.value.scoreA, view.value.scoreB));
const canvasLead = computed(() => {
  if (displayedScene.value !== 'playing') return 'equal';
  if (!view.value.shared) {
    if (state.lead.startsWith('left')) return 'left';
    if (state.lead.startsWith('right')) return 'right';
    return 'equal';
  }
  const delta = playingScoreBar.value.delta;
  return delta === null || delta === 0 ? 'equal' : delta > 0 ? 'left' : 'right';
});
const leadIntensity = computed(() => {
  if (displayedScene.value !== 'playing' || canvasLead.value === 'equal') return 0;
  return Number(Math.min(1, Math.abs(playingScoreBar.value.scale)).toFixed(3));
});
const activeMapMod = computed(() => {
  if (view.value.shared) return view.value.currentMap?.mod || (state.mapType === 'tb' ? 'TB' : state.mapMod);
  return state.mapType === 'tb' ? 'TB' : state.mapMod;
});
const canvasStyle = computed(() => ({
  transform: `scale(${scale.value})`,
  '--lead-intensity': leadIntensity.value,
}));

// Drive per-frame footer, header, and lead-glow choreography directly on the
// target elements so rAF updates never mutate inherited CSS custom properties
// on .broadcast-canvas (which would force full-tree style recalculation).
interface PrismCanvasTargets {
  rosterFooter: HTMLElement | null;
  rosterA: HTMLElement | null;
  rosterB: HTMLElement | null;
  mappoolHead: HTMLElement | null;
  playingRule: HTMLElement | null;
  playingMapRow: HTMLElement | null;
  playingScoreStage: HTMLElement | null;
  playingScoreTrack: HTMLElement | null;
  leadLeft: HTMLElement | null;
  leadRight: HTMLElement | null;
}

let targets: PrismCanvasTargets | null = null;
let stopPrismFrames: (() => void) | null = null;
let lastRoster = '';
let lastMapCard = '';
let lastScoreBar = '';
let lastMpHead = '';
let lastLeadKey = '';

function queryPrismTargets(): PrismCanvasTargets | null {
  const root = canvasEl.value;
  if (!root) return null;
  return {
    rosterFooter: root.querySelector("[data-scene-panel='mappool'] .roster-footer"),
    rosterA: root.querySelector("[data-scene-panel='mappool'] .roster-footer .roster-grid[data-roster='a']"),
    rosterB: root.querySelector("[data-scene-panel='mappool'] .roster-footer .roster-grid[data-roster='b']"),
    mappoolHead: root.querySelector("[data-scene-panel='mappool'] .mappool-head"),
    playingRule: root.querySelector("[data-scene-panel='playing'] .playing-footer-rule"),
    playingMapRow: root.querySelector("[data-scene-panel='playing'] .playing-footer .map-row"),
    playingScoreStage: root.querySelector("[data-scene-panel='playing'] .playing-footer .score-stage"),
    playingScoreTrack: root.querySelector("[data-scene-panel='playing'] .playing-footer .score-track"),
    leadLeft: root.querySelector('.canvas-mood-layer--lead-left'),
    leadRight: root.querySelector('.canvas-mood-layer--lead-right'),
  };
}

function applyPrismLead(scoreBarProgress: number) {
  if (!targets) return;
  const scene = displayedScene.value;
  const lead = canvasLead.value;
  const intensity = scene === 'playing' && lead !== 'equal'
    ? (leadIntensity.value * scoreBarProgress).toFixed(3)
    : '';
  const key = `${lead}:${intensity}`;
  if (key === lastLeadKey) return;
  lastLeadKey = key;
  if (targets.leadLeft) targets.leadLeft.style.opacity = lead === 'left' ? intensity : '';
  if (targets.leadRight) targets.leadRight.style.opacity = lead === 'right' ? intensity : '';
}

function applyPrismCanvasFrame(f: PrismFrame) {
  if (!targets) return;
  const roster = f.rosterProgress.toFixed(3);
  if (roster !== lastRoster) {
    lastRoster = roster;
    const shift = ((1 - f.rosterProgress) * 58).toFixed(2);
    if (targets.rosterFooter) targets.rosterFooter.style.opacity = roster;
    if (targets.rosterA) targets.rosterA.style.transform = `translate3d(-${shift}px, 0, 0)`;
    if (targets.rosterB) targets.rosterB.style.transform = `translate3d(${shift}px, 0, 0)`;
  }

  const mpHead = f.mappoolHeadProgress.toFixed(3);
  if (mpHead !== lastMpHead) {
    lastMpHead = mpHead;
    if (targets.mappoolHead) {
      targets.mappoolHead.style.opacity = mpHead;
      targets.mappoolHead.style.transform = `translate3d(0, ${((1 - f.mappoolHeadProgress) * -8).toFixed(2)}px, 0)`;
    }
  }

  const mapCard = f.mapCardProgress.toFixed(3);
  if (mapCard !== lastMapCard) {
    lastMapCard = mapCard;
    if (targets.playingMapRow) {
      targets.playingMapRow.style.opacity = mapCard;
      targets.playingMapRow.style.transform = `scale(${(0.91 + 0.09 * f.mapCardProgress).toFixed(4)})`;
    }
  }

  const scoreBar = f.scoreBarProgress.toFixed(3);
  if (scoreBar !== lastScoreBar) {
    lastScoreBar = scoreBar;
    const scaleX = `scaleX(${f.scoreBarProgress.toFixed(4)})`;
    if (targets.playingRule) {
      targets.playingRule.style.opacity = scoreBar;
      targets.playingRule.style.transform = scaleX;
    }
    if (targets.playingScoreStage) targets.playingScoreStage.style.opacity = scoreBar;
    if (targets.playingScoreTrack) targets.playingScoreTrack.style.transform = scaleX;
  }

  applyPrismLead(f.scoreBarProgress);
}

function clearPrismCanvasStyles() {
  stopPrismFrames?.();
  stopPrismFrames = null;
  if (targets) {
    if (targets.rosterFooter) targets.rosterFooter.style.opacity = '';
    if (targets.rosterA) targets.rosterA.style.transform = '';
    if (targets.rosterB) targets.rosterB.style.transform = '';
    if (targets.mappoolHead) {
      targets.mappoolHead.style.opacity = '';
      targets.mappoolHead.style.transform = '';
    }
    if (targets.playingRule) {
      targets.playingRule.style.opacity = '';
      targets.playingRule.style.transform = '';
    }
    if (targets.playingMapRow) {
      targets.playingMapRow.style.opacity = '';
      targets.playingMapRow.style.transform = '';
    }
    if (targets.playingScoreStage) targets.playingScoreStage.style.opacity = '';
    if (targets.playingScoreTrack) targets.playingScoreTrack.style.transform = '';
    if (targets.leadLeft) targets.leadLeft.style.opacity = '';
    if (targets.leadRight) targets.leadRight.style.opacity = '';
  }
  targets = null;
  lastRoster = '';
  lastMapCard = '';
  lastScoreBar = '';
  lastMpHead = '';
  lastLeadKey = '';
}

watch(prism.active, active => {
  if (active) {
    clearPrismCanvasStyles();
    targets = queryPrismTargets();
    applyPrismCanvasFrame(prism.getFrame());
    stopPrismFrames = prism.subscribeFrame(applyPrismCanvasFrame);
  } else {
    clearPrismCanvasStyles();
  }
}, { flush: 'post' });

watch([displayedScene, canvasLead, leadIntensity], () => {
  if (prism.active.value) applyPrismLead(prism.getFrame().scoreBarProgress);
});

onUnmounted(clearPrismCanvasStyles);
</script>

<template>
  <div class="review-app" id="reviewApp">
    <ReviewControls v-if="!shared" />
    <main class="canvas-stage" id="canvasStage" ref="stage">
      <div class="canvas-sizer" id="canvasSizer" :style="{ width: `${1920 * scale}px`, height: `${1080 * scale}px` }">
        <div ref="canvasEl" class="broadcast-canvas" id="broadcastCanvas"
          :class="[`mode-${state.mode}`, `layout-${view.count}v${view.count}`, `source-${state.source}`, { 'shared-output': shared, 'motion-ready': motionReady, 'is-prism-transition': prism.active.value }]"
          :data-mode="state.mode" :data-base-mode="state.mode" :data-active-mode="`${view.count}v${view.count}`" :data-ex-layout="view.ex ? '1' : '0'" :data-ex-team="view.ex ? state.exTeam : 'none'" :data-lead="canvasLead" :data-map-mod="activeMapMod" :data-current-scene="displayedScene" :data-winner-team="view.winnerTeam || (view.drawnExhibition ? 'draw' : 'none')" :data-championship="view.isChampionship ? '1' : '0'"
          :aria-label="`1920×1080 ${view.brand || `OCLR ${view.season}`}  ${shared ? '共享直播输出' : '直播布局示意画布'}，当前场景：${sceneLabels[displayedScene]}，常规 ${state.mode}，当前 ${view.modeLabel}`"
          :style="canvasStyle">
          <div class="canvas-mood-glow" aria-hidden="true">
            <div class="canvas-mood-layer canvas-mood-layer--ex-a"></div>
            <div class="canvas-mood-layer canvas-mood-layer--ex-b"></div>
            <div class="canvas-mood-layer canvas-mood-layer--tb"></div>
            <div class="canvas-mood-layer canvas-mood-layer--lead-left"></div>
            <div class="canvas-mood-layer canvas-mood-layer--lead-right"></div>
            <div class="canvas-mood-layer canvas-mood-layer--victory"></div>
          </div>
          <SpectrumGrid />
          <BroadcastAmbient />
          <LazerRibbonEdge />
          <BroadcastHeader />
          <!-- One Playing capture grid remains mounted through gameplay and Ranking. -->
          <div class="scene-stack" v-scene-reveal="{ value: displayedScene, scope: motionScope, enabled: motionReady && !prism.active.value }">
            <WaitingScene />
            <MappoolScene />
            <ArenaScene />
            <VictoryScene />
            <PauseScene />
            <RollScene />
          </div>
          <div class="broadcast-chat" data-broadcast-chat :data-visible="chatVisible ? 'true' : 'false'"
            :aria-hidden="!chatVisible">
            <ChatPanel />
          </div>
        </div>
        <PrismSceneTransition
          :active="prism.active.value"
          :scale="scale"
          :direction="prism.direction.value"
          :callout="prism.callout.value"
          :brand="{ custom: view.isCustom, title: view.brand || '', logoMode: view.logoMode, logoUrl: view.logoUrl }"
          :get-frame="prism.getFrame"
          :subscribe-frame="prism.subscribeFrame" />
      </div>
    </main>
  </div>
</template>
