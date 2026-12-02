<script setup lang="ts">
import { tierHue, tierLabel } from '../rosterDisplay';

defineProps<{ tier?: number }>();
</script>

<template>
  <span v-if="tier != null" class="roster-player-badge" :data-tier="tier"
    :style="{ '--tier-hue': tierHue(tier) }" :title="tierLabel(tier)">{{ tierLabel(tier) }}</span>
</template>
