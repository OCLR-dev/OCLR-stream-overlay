<script setup lang="ts">
import { tierLabel, tierTone } from '../rosterDisplay';
defineProps<{ tier?: number; compact?: boolean }>();
</script>

<template>
  <span v-if="tier != null" class="roster-player-badge" :data-tier="tier" :data-tier-tone="tierTone(tier)" :title="tierLabel(tier)" :aria-label="tierLabel(tier)">{{ compact && tier === 0 ? 'C' : tierLabel(tier) }}</span>
</template>
