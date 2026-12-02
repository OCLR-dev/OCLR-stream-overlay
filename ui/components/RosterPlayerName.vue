<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{ text: string }>();
const viewport = ref<HTMLElement>();
const label = ref<HTMLElement>();
let observer: ResizeObserver | undefined;
let frame = 0;
let disposed = false;

function fit() {
  const box = viewport.value;
  const text = label.value;
  if (!box || !text) return;
  const available = box.getBoundingClientRect().width;
  if (available <= 0) return;

  text.style.removeProperty('font-size');
  const naturalWidth = text.getBoundingClientRect().width;
  if (naturalWidth <= available) return;

  const baseSize = parseFloat(getComputedStyle(text).fontSize);
  let ceiling = baseSize * available / naturalWidth;
  text.style.fontSize = `${ceiling}px`;
  if (text.getBoundingClientRect().width <= available) return;

  // Some glyph widths change non-linearly with font size. Find a size that fits
  // after the estimate, using the actual rendered width rather than character count.
  let floor = 0;
  for (let step = 0; step < 8; step++) {
    const size = (floor + ceiling) / 2;
    text.style.fontSize = `${size}px`;
    if (text.getBoundingClientRect().width <= available) floor = size;
    else ceiling = size;
  }
  text.style.fontSize = `${floor}px`;
}

function schedule() {
  if (disposed) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(fit);
}

watch(() => props.text, schedule, { flush: 'post' });
onMounted(() => {
  observer = new ResizeObserver(schedule);
  if (viewport.value) observer.observe(viewport.value);
  void document.fonts.ready.then(schedule);
  schedule();
});
onBeforeUnmount(() => {
  disposed = true;
  observer?.disconnect();
  cancelAnimationFrame(frame);
});
</script>

<template>
  <span ref="viewport" class="waiting-player-name" :title="text">
    <span ref="label" class="roster-player-name-text">{{ text }}</span>
  </span>
</template>
