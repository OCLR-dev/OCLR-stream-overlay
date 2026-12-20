<script setup lang="ts">
import { computed } from 'vue';
import { useOverlay } from '../useOverlay';
import PovGrid from './PovGrid.vue';
import MapInfo from './MapInfo.vue';
import { scoreDifference } from '../scoreDifference';
import ScoreDifferenceLabel from './ScoreDifferenceLabel.vue';

const { state, displayedScene, view, roomTotals, scoreMotion, scoreScope } = useOverlay();
const isReady = computed(() => displayedScene.value === 'playing' && !roomTotals.value);
const scoreBar = computed(() => scoreDifference(
  view.value.scoreA,
  view.value.scoreB
));
const actualLead = computed(() => {
  const delta = scoreBar.value.delta;
  return delta === null || delta === 0 ? 'equal' : delta > 0 ? 'left-small' : 'right-small';
});
const effectiveLead = computed(() => (view.value.shared ? actualLead.value : state.lead));
</script>

<template>
  <section class="scene" :class="{ 'is-active': displayedScene === 'playing' }"
    :inert="displayedScene !== 'playing'" :aria-hidden="displayedScene !== 'playing'" data-scene-panel="playing" aria-label="Playing">
    <div class="scene-body playing-body"><PovGrid /></div>
    <footer class="scene-footer playing-footer">
      <div class="score-stage" id="scoreStage" :data-lead="effectiveLead" :data-ready="isReady ? '1' : undefined" role="group"
        :style="{ '--score-position': `${50 + scoreBar.scale * 50}%` }"
        :aria-label="`左队 RED ${view.names.a} ${view.scoreA}，右队 BLUE ${view.names.b} ${view.scoreB}`">
        <div class="score-track" aria-hidden="true">
          <span class="score-fill"></span>
          <span class="score-center-anchor"></span>
          <span class="score-needle"></span>
        </div>
        <div class="score-delta-slot">
          <ScoreDifferenceLabel side="left" :difference="scoreBar"
            :enabled="displayedScene === 'playing' && view.showPlayingScores"
            :motion-enabled="scoreMotion" :scope="scoreScope" />
          <ScoreDifferenceLabel side="right" :difference="scoreBar"
            :enabled="displayedScene === 'playing' && view.showPlayingScores"
            :motion-enabled="scoreMotion" :scope="scoreScope" />
          <Transition name="score-delta-fade">
            <strong v-if="view.showPlayingScores && scoreBar.delta === 0" class="score-delta-neutral">TIE · 0</strong>
          </Transition>
        </div>
      </div>
      <MapInfo />
    </footer>
  </section>
</template>
