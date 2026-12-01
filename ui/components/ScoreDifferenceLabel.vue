<script setup lang="ts">
import { computed } from 'vue';
import { formatTeamScore } from '../scoreFormat';
import { useScoreDifferenceLabel } from '../useScoreDifferenceLabel';

const props = defineProps<{
  side: 'left' | 'right';
  difference: { delta: number | null; scale: number };
  enabled: boolean;
}>();
const { visible, displayed } = useScoreDifferenceLabel(
  props.side,
  () => props.difference,
  () => props.enabled
);
const text = computed(() => {
  const value = `+${formatTeamScore(Math.abs(displayed.value.delta))}`;
  return props.side === 'left' ? `◀ ${value}` : `${value} ▶`;
});
</script>

<template>
  <Transition name="score-delta-fade">
    <strong v-show="visible" class="score-delta" :data-side="side"
      :style="{ '--score-label-position': `${50 + displayed.scale * 50}%` }">{{ text }}</strong>
  </Transition>
</template>
