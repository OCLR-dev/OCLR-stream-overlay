<script setup lang="ts">
import { computed } from 'vue';
import { useOverlay } from '../useOverlay';
import type { Team } from '../model';
import ScrollingText from './ScrollingText.vue';
import TierBadge from './TierBadge.vue';
import { tierLabel } from '../rosterDisplay';

const props = defineProps<{ team: Team; playing?: boolean }>();
const { view } = useOverlay();

type RosterPlayer = { name: string | null; osuId: number | null };
const players = computed(() => props.playing ? view.value.roster(props.team) : view.value.fullRoster(props.team));
// Use the displayed squad, not transient room presence, to keep the layout stable.
const cardLayout = computed(() => !props.playing && players.value.length > 0 && players.value.length <= 4);
const compact = computed(() => !props.playing && players.value.length >= 7);
const columns = computed(() => props.playing ? view.value.count : cardLayout.value ? players.value.length : Math.max(1, Math.min(4, Math.ceil(players.value.length / 2))));
const rows = computed(() => props.playing || cardLayout.value ? 1 : Math.ceil(players.value.length / columns.value));
const displayName = (player: RosterPlayer) =>
  player.name?.trim() || (player.osuId != null ? String(player.osuId) : '未知');
const initial = (player: RosterPlayer) => [...displayName(player)][0]?.toUpperCase();
const hideBroken = (event: Event) => {
  if (event.target instanceof HTMLImageElement) event.target.hidden = true;
};
</script>

<template>
  <div class="roster-grid" :data-roster="team" :data-layout="cardLayout ? 'cards' : 'strips'" :data-compact="compact" :data-dense="players.length > 8"
    :style="{ '--roster-columns': columns, '--roster-rows': rows }"
    :aria-label="view.names[team] + (playing ? ' 当前捕获槽位' : ' 队伍完整名单')">
    <article v-for="player in players" :key="player.id" class="player-card" :class="{ 'is-present': player.present }"
      :data-team="team" :data-slot="player.slot" :data-player-id="player.id" :data-present="!!player.present"
      :title="player.present ? 'tosu 已捕获 · 房间内' : 'tosu 未捕获'"
      :aria-label="[displayName(player), tierLabel(player.tier), player.present ? 'tosu 已捕获，房间内' : 'tosu 未捕获'].filter(Boolean).join('，')">
      <Transition name="player-swap" mode="out-in">
        <div class="player-identity" :key="(player.osuId ?? 'anonymous') + ':' + displayName(player)">
          <div class="player-card-bg" aria-hidden="true">
            <span class="player-cover-fallback"></span>
            <img v-if="player.osuId != null" class="player-cover" :src="'/api/players/' + player.osuId + '/cover'" alt=""
              @error="hideBroken">
          </div>
          <span class="player-avatar player-avatar-fallback" aria-hidden="true">
            <svg v-if="player.osuId == null" data-default-avatar viewBox="0 0 32 32" width="70%" height="70%" fill="currentColor"><circle cx="16" cy="10" r="7"/><path d="M3 31v-3a13 13 0 0 1 26 0v3Z"/></svg>
            <template v-else>{{ initial(player) }}</template>
          </span>
          <img v-if="player.osuId != null" class="player-avatar" :src="'https://a.ppy.sh/' + player.osuId"
            :alt="displayName(player) + ' 的 osu! 头像'" @error="hideBroken">
          <div class="player-roster-copy">
            <ScrollingText class="waiting-player-name" :text="displayName(player)" motion="bounce" :title="displayName(player)" />
            <TierBadge :tier="player.tier" :compact="compact" />
          </div>
        </div>
      </Transition>
    </article>
  </div>
</template>
