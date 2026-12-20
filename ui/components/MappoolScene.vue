<script setup lang="ts">
import { useOverlay } from '../useOverlay';
import MapColumns from './MapColumns.vue';
import RosterFooter from './RosterFooter.vue';

const { displayedScene } = useOverlay();
</script>

<template>
  <section class="scene" :class="{ 'is-active': displayedScene === 'mappool' }" :inert="displayedScene !== 'mappool'" :aria-hidden="displayedScene !== 'mappool'" data-scene-panel="mappool" aria-label="图池">
    <div class="scene-body mappool-body">
      <MapColumns />
    </div>
    <RosterFooter />
  </section>
</template>
