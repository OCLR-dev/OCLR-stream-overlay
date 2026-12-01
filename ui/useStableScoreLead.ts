import { readonly, ref, watch } from 'vue';

// Presentation only: expose an enabled lead immediately; CSS owns the fade.
export function useStableScoreLead(delta: () => number | null, enabled: () => boolean) {
  const visible = ref(false);
  watch(
    () => enabled() ? Math.sign(delta() ?? 0) : 0,
    lead => { visible.value = lead !== 0; },
    { immediate: true, flush: 'sync' }
  );
  return readonly(visible);
}
