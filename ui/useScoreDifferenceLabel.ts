import { computed, readonly, shallowRef, watch } from 'vue';
import { useStableScoreLead } from './useStableScoreLead.ts';

type Difference = { delta: number | null; scale: number };

// Each side owns its timer and the last confirmed presentation. The outgoing
// label keeps its number and endpoint while the other side starts confirming.
export function useScoreDifferenceLabel(
  side: 'left' | 'right',
  difference: () => Difference,
  enabled: () => boolean
) {
  const current = computed(difference);
  const ownLead = computed(() => {
    const delta = current.value.delta;
    return delta !== null && (side === 'left' ? delta > 0 : delta < 0);
  });
  const visible = useStableScoreLead(() => current.value.delta, () => enabled() && ownLead.value);
  const displayed = shallowRef({ delta: 0, scale: 0 });
  watch(
    () => visible.value && ownLead.value ? current.value : null,
    value => {
      if (value !== null) displayed.value = { delta: value.delta!, scale: value.scale };
    },
    { immediate: true, flush: 'sync' }
  );
  return { visible, displayed: readonly(displayed) };
}
