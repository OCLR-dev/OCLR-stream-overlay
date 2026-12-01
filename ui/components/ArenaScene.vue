<script setup lang="ts">
import { useOverlay } from '../useOverlay';
import PovGrid from './PovGrid.vue';
import MapInfo from './MapInfo.vue';
import PlayerRoster from './PlayerRoster.vue';
import { computed } from 'vue';
import { scoreDifference } from '../scoreDifference';
import ScoreDifferenceLabel from './ScoreDifferenceLabel.vue';
const { state, view } = useOverlay();
const scoreBar = computed(() => scoreDifference(
  view.value.scoreA,
  view.value.scoreB
));
const actualLead = computed(() => {
  const delta = scoreBar.value.delta;
  return delta === null || delta === 0 ? 'equal' : delta > 0 ? 'left-small' : 'right-small';
});
</script>

<template>
  <section class="scene" :class="{ 'is-active': state.scene === 'playing' }"
    :inert="state.scene !== 'playing'" :aria-hidden="state.scene !== 'playing'" data-scene-panel="playing" aria-label="Playing">
    <div class="scene-body playing-body"><PovGrid /></div>
    <footer class="scene-footer playing-footer">
      <div class="score-stage" id="scoreStage" :data-lead="view.shared ? actualLead : state.lead" role="group"
        :style="{ '--score-position': `${50 + scoreBar.scale * 50}%` }"
        :aria-label="`左队 RED ${view.names.a} ${view.scoreA}，右队 BLUE ${view.names.b} ${view.scoreB}`">
        <div class="score-track" aria-hidden="true">
          <span class="score-fill"></span>
          <span class="score-center-anchor"></span>
        </div>
        <span class="score-tip" :style="{ opacity: scoreBar.scale === 0 ? 0 : 1 }" aria-hidden="true"></span>
        <span class="score-caption">SCORE DIFFERENCE / 实时分差</span>
        <ScoreDifferenceLabel side="left" :difference="scoreBar"
          :enabled="state.scene === 'playing' && view.showPlayingScores" />
        <ScoreDifferenceLabel side="right" :difference="scoreBar"
          :enabled="state.scene === 'playing' && view.showPlayingScores" />
      </div>
      <div class="playing-rosters" aria-label="当前游戏捕获槽位选手">
        <PlayerRoster team="a" playing />
        <PlayerRoster team="b" playing />
      </div>
      <MapInfo />
    </footer>
  </section>
</template>
