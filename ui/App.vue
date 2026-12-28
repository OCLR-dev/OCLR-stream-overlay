<script setup lang="ts">
import { computed, onUnmounted, provide, ref, watch } from 'vue';
import { vSceneReveal } from './motion';
import { createOverlay, overlayKey, useCanvasFit } from './useOverlay';
import { sceneLabels } from './model';
import { scoreDifference } from './scoreDifference';
import { broadcastAccentVars } from './consoleAccent';
import type { PrismFrame } from './prismTransition';
import ReviewControls from './components/ReviewControls.vue';
import BroadcastMasthead from './components/BroadcastMasthead.vue';
import BroadcastHeader from './components/BroadcastHeader.vue';
import BroadcastAmbient from './components/BroadcastAmbient.vue';
import ChatPanel from './components/ChatPanel.vue';
import WaitingScene from './components/WaitingScene.vue';
import MappoolScene from './components/MappoolScene.vue';
import ArenaScene from './components/ArenaScene.vue';
import VictoryScene from './components/VictoryScene.vue';
import PauseScene from './components/PauseScene.vue';
import RollScene from './components/RollScene.vue';
import LdcScoreLayer from './components/LdcScoreLayer.vue';
import PrismSceneTransition from './components/PrismSceneTransition.vue';

const shared = location.pathname === '/overlay';
const controller = createOverlay(shared);
provide(overlayKey, controller);
const { state, displayedScene, prism, view, roomTotals, motionReady, motionScope } = controller;
const { stage, scale } = useCanvasFit();
const canvasEl = ref<HTMLElement | null>(null);

// Chat mounts once outside the scene stack. Match Chat stays visible during
// Playing pre-start (Ready), and hides smoothly once live play / Ranking starts.
const chatScene = new Set(['waiting', 'roll', 'mappool', 'playing', 'victory', 'pause']);
const chatVisible = computed(() => chatScene.has(displayedScene.value));
const matchChatHidden = computed(() => {
  if (displayedScene.value === 'victory') return !view.value.hasVictoryBpSummary;
  if (displayedScene.value !== 'playing') return false;
  if (!view.value.shared) return true;
  return view.value.roomIpc === 3 || view.value.roomIpc === 4 || roomTotals.value;
});
const victoryBpFooter = computed(() => displayedScene.value === 'victory' && view.value.hasVictoryBpSummary);
const bottomEmpty = computed(() => displayedScene.value === 'victory' && !victoryBpFooter.value && !view.value.showStreamChat);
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
  ...broadcastAccentVars(view.value.accentColor),
}));

const returnInfo = computed(() => ({
  stageLine: view.value.warmup ? 'WARM-UP' : view.value.meta.label,
  names: view.value.names,
  flags: view.value.flags,
  series: view.value.series,
  warmup: view.value.warmup,
  nextPhase: view.value.returnNextPhase,
  nextTeam: view.value.bpCurrent?.team ?? (view.value.matchPointTeam === 'a' || view.value.matchPointTeam === 'b' ? view.value.matchPointTeam : null),
  pickFirst: state.pickFirst === 'a' || state.pickFirst === 'b' ? state.pickFirst : null,
  banFirst: state.banFirst === 'a' || state.banFirst === 'b' ? state.banFirst : null,
  exhibition: view.value.exhibition,
}));

interface PrismCanvasTargets {
  rosterFooter: HTMLElement | null;
  rosterA: HTMLElement | null;
  rosterB: HTMLElement | null;
  playingMapRow: HTMLElement | null;
  playingScoreStage: HTMLElement | null;
  playingScoreTrack: HTMLElement | null;
  headerChaseScores: HTMLElement | null;
  headerChaseReady: HTMLElement | null;
  headerTurnCue: HTMLElement | null;
  leadLeft: HTMLElement | null;
  leadRight: HTMLElement | null;
}

let targets: PrismCanvasTargets | null = null;
let stopPrismFrames: (() => void) | null = null;
let lastRoster = '';
let lastMapCard = '';
let lastScoreBar = '';
let lastMappoolHead = '';
let lastLeadKey = '';

function queryPrismTargets(): PrismCanvasTargets | null {
  const root = canvasEl.value;
  if (!root) return null;
  return {
    rosterFooter: root.querySelector("[data-scene-panel='mappool'] .roster-footer"),
    rosterA: root.querySelector("[data-scene-panel='mappool'] .roster-footer .roster-grid[data-roster='a']"),
    rosterB: root.querySelector("[data-scene-panel='mappool'] .roster-footer .roster-grid[data-roster='b']"),
    playingMapRow: root.querySelector("[data-scene-panel='playing'] .playing-footer .map-row"),
    playingScoreStage: root.querySelector("[data-scene-panel='playing'] .playing-footer .score-stage"),
    playingScoreTrack: root.querySelector("[data-scene-panel='playing'] .playing-footer .score-track"),
    headerChaseScores: root.querySelector('.broadcast-header .p-chase-scores'),
    headerChaseReady: root.querySelector('.broadcast-header .p-chase-ready'),
    headerTurnCue: root.querySelector('.broadcast-header .p-turn-cue'),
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
  const fromRoll = prism.direction.value === 'roll-to-mappool';
  if (!fromRoll) {
    const roster = f.rosterProgress.toFixed(3);
    if (roster !== lastRoster) {
      lastRoster = roster;
      const shift = ((1 - f.rosterProgress) * 42).toFixed(2);
      if (targets.rosterFooter) targets.rosterFooter.style.opacity = roster;
      if (targets.rosterA) targets.rosterA.style.transform = `translate3d(-${shift}px, 0, 0)`;
      if (targets.rosterB) targets.rosterB.style.transform = `translate3d(${shift}px, 0, 0)`;
    }
  }

  const mapCard = f.mapCardProgress.toFixed(3);
  if (mapCard !== lastMapCard) {
    lastMapCard = mapCard;
    if (targets.playingMapRow) {
      targets.playingMapRow.style.opacity = mapCard;
      targets.playingMapRow.style.transform = `scale(${(0.95 + 0.05 * f.mapCardProgress).toFixed(4)})`;
    }
  }

  const scoreBar = f.scoreBarProgress.toFixed(3);
  if (scoreBar !== lastScoreBar) {
    lastScoreBar = scoreBar;
    const scaleX = `scaleX(${f.scoreBarProgress.toFixed(4)})`;
    if (targets.playingScoreStage) targets.playingScoreStage.style.opacity = scoreBar;
    if (targets.playingScoreTrack) targets.playingScoreTrack.style.transform = scaleX;
    if (targets.headerChaseScores) targets.headerChaseScores.style.opacity = scoreBar;
    if (targets.headerChaseReady) targets.headerChaseReady.style.opacity = scoreBar;
  }

  const mappoolHead = f.mappoolHeadProgress.toFixed(3);
  if (mappoolHead !== lastMappoolHead) {
    lastMappoolHead = mappoolHead;
    if (targets.headerTurnCue) targets.headerTurnCue.style.opacity = mappoolHead;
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
    if (targets.playingMapRow) {
      targets.playingMapRow.style.opacity = '';
      targets.playingMapRow.style.transform = '';
    }
    if (targets.playingScoreStage) targets.playingScoreStage.style.opacity = '';
    if (targets.playingScoreTrack) targets.playingScoreTrack.style.transform = '';
    if (targets.headerChaseScores) targets.headerChaseScores.style.opacity = '';
    if (targets.headerChaseReady) targets.headerChaseReady.style.opacity = '';
    if (targets.headerTurnCue) targets.headerTurnCue.style.opacity = '';
    if (targets.leadLeft) targets.leadLeft.style.opacity = '';
    if (targets.leadRight) targets.leadRight.style.opacity = '';
  }
  targets = null;
  lastRoster = '';
  lastMapCard = '';
  lastScoreBar = '';
  lastMappoolHead = '';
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
          :data-mode="state.mode" :data-base-mode="state.mode" :data-active-mode="`${view.count}v${view.count}`"
          :data-ex-layout="view.ex ? '1' : '0'" :data-ex-team="view.ex ? state.exTeam : 'none'"
          :data-lead="canvasLead" :data-map-mod="activeMapMod" :data-current-scene="displayedScene"
          :data-winner-team="view.winnerTeam || (view.drawnExhibition ? 'draw' : 'none')"
          :data-championship="view.isChampionship ? '1' : '0'"
          :data-stream-chat="view.showStreamChat ? '1' : '0'"
          :data-match-chat-hidden="matchChatHidden ? '1' : '0'"
          :data-has-bp-footer="victoryBpFooter ? '1' : '0'"
          :data-bottom-empty="bottomEmpty ? '1' : '0'"
          :data-logo="view.logoMode"
          :aria-label="`1920×1080 ${view.brand || `OCLR ${view.season}`} ${shared ? '共享直播输出' : '直播布局示意画布'}，当前场景：${sceneLabels[displayedScene]}，常规 ${state.mode}，当前 ${view.modeLabel}`"
          :style="canvasStyle">
          <div class="canvas-mood-glow" aria-hidden="true">
            <div class="canvas-mood-layer canvas-mood-layer--ex-a"></div>
            <div class="canvas-mood-layer canvas-mood-layer--ex-b"></div>
            <div class="canvas-mood-layer canvas-mood-layer--tb"></div>
            <div class="canvas-mood-layer canvas-mood-layer--lead-left"></div>
            <div class="canvas-mood-layer canvas-mood-layer--lead-right"></div>
            <div class="canvas-mood-layer canvas-mood-layer--victory"></div>
          </div>
          <BroadcastAmbient />
          <BroadcastMasthead />
          <div class="p-bottom-backdrop" aria-hidden="true"></div>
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
        <LdcScoreLayer
          :active="displayedScene === 'playing' && view.ldcActive && Boolean(view.ldcCalculation)"
          :scale="scale"
          :source="state.source"
          :ipc-state="view.roomIpc"
          :calculation="view.ldcCalculation"
          :mask="view.ldcMask" />
        <PrismSceneTransition
          :active="prism.active.value"
          :scale="scale"
          :direction="prism.direction.value"
          :callout="prism.callout.value"
          :return-info="returnInfo"
          :brand="{ custom: view.isCustom, title: view.brand || '', logoMode: view.logoMode, logoUrl: view.logoUrl, accentColor: view.accentColor }"
          :get-frame="prism.getFrame"
          :subscribe-frame="prism.subscribeFrame" />
      </div>
    </main>
  </div>
</template>
