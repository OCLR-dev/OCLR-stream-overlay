import { readonly, ref, watch } from 'vue';

// Presentation only: scores and the moving bar remain live. Confirm the side,
// not the score value, so normal scoring never restarts the 500ms wait.
export function useStableScoreLead(delta: () => number | null, enabled: () => boolean) {
  const visible = ref(false);
  watch(
    () => enabled() ? Math.sign(delta() ?? 0) : 0,
    (lead, _previous, onCleanup) => {
      visible.value = false;
      if (lead === 0) return;
      const timer = setTimeout(() => { visible.value = true; }, 500);
      onCleanup(() => clearTimeout(timer));
    },
    { immediate: true, flush: 'sync' }
  );
  return readonly(visible);
}
