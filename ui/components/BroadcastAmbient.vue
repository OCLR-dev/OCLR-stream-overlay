<script setup lang="ts">
// Paper & Ink architectural ambient backdrop: warm daylight glow + subtle 28px dot matrix.
// Opacity shifts smoothly between scenes without remounting or jumping timelines.
</script>

<template>
  <div class="broadcast-ambient" aria-hidden="true">
    <div class="ambient-layer ambient-layer--paper-grain"></div>
    <div class="ambient-layer ambient-layer--daylight"></div>
  </div>
</template>
