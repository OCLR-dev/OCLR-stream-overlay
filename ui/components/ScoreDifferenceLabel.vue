<script setup lang="ts">
import { computed } from 'vue';
import { formatTeamScore } from '../scoreFormat';
import { useScoreDifferenceLabel } from '../useScoreDifferenceLabel';
import ScoreCounter from './ScoreCounter.vue';

const props = defineProps<{
  side: 'left' | 'right';
  difference: { delta: number | null; scale: number };
  enabled: boolean;
  motionEnabled: boolean;
  scope: string;
}>();
const { visible, displayed } = useScoreDifferenceLabel(
  props.side,
  () => props.difference,
  () => props.enabled
);
const value = computed(() => formatTeamScore(Math.abs(displayed.value.delta)));
</script>

<template>
  <Transition name="score-delta-fade">
    <strong v-show="visible" class="score-delta" :data-side="side"
      :style="{ '--score-label-position': `${50 + displayed.scale * 50}%` }"
      :aria-label="`+${value}`">
      <template v-if="side === 'left'">◀ </template>+<ScoreCounter :value="value" :scope="scope"
        :enabled="motionEnabled && visible" animate-decrease /><template v-if="side === 'right'"> ▶</template>
    </strong>
  </Transition>
</template>
