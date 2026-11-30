<script setup lang="ts">
import { computed } from 'vue';
import { useOverlay } from '../useOverlay';
import type { Team } from '../model';
import ScrollingText from './ScrollingText.vue';

const props = defineProps<{ team: Team }>();
const { view } = useOverlay();

// Matches the website DraftTierBadge hue palette and fallback.
const tierHues = [220, 165, 215, 282, 43, 338];
const tierLabel = (tier?: number) => tier === 0 ? 'Captain' : tier == null ? '' : 'Tier ' + tier;

type RosterPlayer = { name: string | null; osuId: number | null };
const players = computed(() => {
  const roster = view.value.fullRoster(props.team);
  return Array.from({ length: 8 }, (_, index) => roster[index] ?? {
    id: props.team + '-empty-' + (index + 1), slot: index + 1, name: null, osuId: null, tier: undefined,
  });
});
const displayName = (player: RosterPlayer) =>
  player.name?.trim() || (player.osuId != null ? String(player.osuId) : '未知');
const initial = (player: RosterPlayer) => [...displayName(player)][0]?.toUpperCase();
const hideBroken = (event: Event) => {
  if (event.target instanceof HTMLImageElement) event.target.hidden = true;
};
</script>

<template>
  <div class="roster-grid" :data-roster="team" :aria-label="view.names[team] + ' 队伍名单'">
    <article v-for="player in players" :key="player.id" class="player-card"
      :data-team="team" :data-slot="player.slot" :data-player-id="player.id"
      :aria-label="[displayName(player), tierLabel(player.tier)].filter(Boolean).join('，')">
      <Transition name="player-swap" mode="out-in">
        <div class="player-identity" :key="(player.osuId ?? 'anonymous') + ':' + displayName(player)">
          <div class="player-card-bg" aria-hidden="true">
            <span class="player-cover-fallback"></span>
            <img v-if="player.osuId != null" class="player-cover" :src="'/api/players/' + player.osuId + '/cover'" alt=""
              @error="hideBroken">
          </div>
          <span class="player-avatar player-avatar-fallback" aria-hidden="true">{{ initial(player) }}</span>
          <img v-if="player.osuId != null" class="player-avatar" :src="'https://a.ppy.sh/' + player.osuId"
            :alt="displayName(player) + ' 的 osu! 头像'" @error="hideBroken">
          <div class="player-roster-copy">
            <ScrollingText class="player-name" :text="displayName(player)" motion="bounce" :title="displayName(player)" />
            <span v-if="player.tier != null" class="player-roster-role" :data-draft-tier="player.tier"
              :style="{ '--tier-hue': tierHues[player.tier] ?? (player.tier * 137.508) % 360 }">{{ tierLabel(player.tier) }}</span>
          </div>
        </div>
      </Transition>
    </article>
  </div>
</template>
