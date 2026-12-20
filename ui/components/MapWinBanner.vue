<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue';
import { latestAutoWinAward, shortenWinTeamName } from '../autoWinAward';
import type { Team } from '../model';
import { useOverlay } from '../useOverlay';
import TeamFlag from './TeamFlag.vue';

const { session, view, motionScope } = useOverlay();
const DURATION = 5000;

interface Banner {
  sequence: number;
  team: Team;
  name: string;
}

const banner = ref<Banner | null>(null);
let sequence = 0;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let baselineScope: string | null = null;
let lastAwardId: string | null = null;

const show = (team: Team) => {
  sequence += 1;
  banner.value = { sequence, team, name: shortenWinTeamName(view.value.names[team]) };
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { banner.value = null; }, DURATION);
};

// Establish a silent baseline after load, reconnect or a new match. Only an
// award that arrives while this overlay is live may start the celebration.
watch([session, motionScope], ([current, currentScope]) => {
  if (!current) return;
  const award = latestAutoWinAward(current);
  if (baselineScope !== currentScope) {
    const previousScope = baselineScope;
    baselineScope = currentScope;
    lastAwardId = award?.id ?? null;
    // A reconnect may reveal an award that happened while this output was
    // offline. It is history, not a live event: drop any stale sweep and
    // re-baseline without replaying it.
    if (previousScope !== null) {
      clearTimeout(hideTimer);
      banner.value = null;
    }
    return;
  }
  if (!award || award.id === lastAwardId) return;
  lastAwardId = award.id;
  show(award.team);
}, { immediate: true });

onUnmounted(() => clearTimeout(hideTimer));
</script>

<template>
  <div v-if="banner" class="map-win-layer" aria-hidden="true">
    <div :key="banner.sequence" class="map-win-banner" :data-team="banner.team" data-map-win-banner>
      <span class="map-win-blade" aria-hidden="true"></span>
      <div class="map-win-plate">
        <span class="map-win-sheen" aria-hidden="true"></span>
        <div class="map-win-inner">
          <TeamFlag class="map-win-flag" :name="banner.name" decorative />
          <div class="map-win-copy">
            <span class="map-win-kicker">{{ banner.team === 'a' ? 'RED SIDE' : 'BLUE SIDE' }} · MAP VICTORY · 单图胜利</span>
            <strong class="map-win-name">{{ banner.name }}</strong>
          </div>
          <span class="map-win-point">+1 PT</span>
        </div>
      </div>
    </div>
  </div>
</template>
