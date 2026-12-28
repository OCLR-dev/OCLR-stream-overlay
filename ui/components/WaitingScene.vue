<script setup lang="ts">
import { computed } from 'vue';
import { useOverlay } from '../useOverlay';
import type { RosterMember, Team } from '../model';
import { tierLabel } from '../rosterDisplay';
import { realRosterMembers, winnerHeadlineTier } from '../victoryDisplay';
import RosterPlayerName from './RosterPlayerName.vue';
import TeamFlag from './TeamFlag.vue';
import TierBadge from './TierBadge.vue';

const { state, displayedScene, view } = useOverlay();

const displayName = (player: RosterMember) =>
  player.name?.trim() || (player.osuId != null ? String(player.osuId) : '—');
const avatarUrl = (player: RosterMember) =>
  player.osuId != null ? `https://a.ppy.sh/${player.osuId}` : 'https://a.ppy.sh/';
const initial = (text: string) =>
  [...text.replace(/\s+/g, '')].slice(0, 2).join('').toUpperCase() || '?';
const hideBroken = (event: Event) => {
  if (event.target instanceof HTMLImageElement) event.target.hidden = true;
};

const teamRoster = (team: Team) => realRosterMembers(view.value.fullRoster(team), view.value.hasRoster(team));
const rosterA = computed(() => teamRoster('a'));
const rosterB = computed(() => teamRoster('b'));
const hasAnyRoster = computed(() => rosterA.value.length > 0 || rosterB.value.length > 0);
const is1v1Portrait = computed(() =>
  state.mode === '1v1' && hasAnyRoster.value && rosterA.value.length <= 1 && rosterB.value.length <= 1,
);

const maxRosterCount = computed(() => Math.max(rosterA.value.length, rosterB.value.length));
const rosterDensity = computed<'spacious' | 'double' | 'triple'>(() => {
  if (maxRosterCount.value <= 4) return 'spacious';
  if (maxRosterCount.value <= 10) return 'double';
  return 'triple';
});

const presenceLabel = (player: RosterMember) => (player.present ? 'tosu 已捕获 · 房间内' : 'tosu 未捕获');
const teamNameTier = (name: string) => winnerHeadlineTier(name || '');
const singlePlayer = (team: Team) => (team === 'a' ? rosterA.value[0] : rosterB.value[0]) || null;
const inRoomCount = (team: Team) => teamRoster(team).filter(player => player.present).length;
</script>

<template>
  <section class="scene" :class="{ 'is-active': displayedScene === 'waiting' }" :inert="displayedScene !== 'waiting'"
    :aria-hidden="displayedScene !== 'waiting'" data-scene-panel="waiting" aria-label="等待选手">
    <div class="scene-body waiting-body">
      <!-- 1v1 Portrait Hero Mode -->
      <div v-if="is1v1Portrait" class="w-1v1">
        <template v-for="team in (['a', 'b'] as const)" :key="team">
          <div v-if="team === 'b'" class="w-1v1-spine" aria-hidden="true">
            <strong>VS</strong>
          </div>
          <article class="w-1v1-card"
            :class="{
              'is-present': Boolean(singlePlayer(team)?.present),
              'in-room-a': team === 'a' && Boolean(singlePlayer(team)?.present),
              'in-room-b': team === 'b' && Boolean(singlePlayer(team)?.present),
            }"
            :data-team="team" :data-team-panel="team" :data-present="Boolean(singlePlayer(team)?.present)">
            <div class="w-1v1-top">
              <span class="w-kicker" :class="`w-kicker--${team}`">{{ team === 'a' ? 'RED' : 'BLUE' }}</span>
              <span v-if="view.ready(team)" class="ready-stamp"><i aria-hidden="true"></i>READY</span>
            </div>

            <div class="w-1v1-portrait">
              <div class="p-rs-ava w-1v1-ava">
                <span class="p-rs-ava-fallback" aria-hidden="true">
                  {{ initial(singlePlayer(team) ? displayName(singlePlayer(team)!) : view.names[team]) }}
                </span>
                <img v-if="singlePlayer(team)?.osuId != null" :src="avatarUrl(singlePlayer(team)!)"
                  :alt="`${displayName(singlePlayer(team)!)} 的 osu! 头像`" @error="hideBroken">
              </div>
              <div class="w-1v1-name"
                :data-size="teamNameTier(singlePlayer(team) ? displayName(singlePlayer(team)!) : view.names[team])"
                :title="singlePlayer(team) ? displayName(singlePlayer(team)!) : view.names[team]">
                {{ singlePlayer(team) ? displayName(singlePlayer(team)!) : view.names[team] }}
              </div>
              <div v-if="singlePlayer(team)?.tier != null" class="w-1v1-meta">
                <TierBadge :tier="singlePlayer(team)!.tier" />
              </div>
            </div>
            <div aria-hidden="true"></div>
          </article>
        </template>
      </div>

      <!-- Team Mode (0 / 2–20 players adaptive) -->
      <div v-else class="w-team-wrap" :class="{ 'is-empty': !hasAnyRoster }">
        <div class="w-hero">
          <div class="w-side w-side--a">
            <TeamFlag class="w-hero-flag team-flag--a" :name="view.names.a" :src="view.flags.a" />
            <div class="w-side-copy">
              <div class="w-side-kicker-row">
                <span class="w-kicker w-kicker--a">RED</span>
                <span v-if="view.ready('a')" class="ready-stamp"><i aria-hidden="true"></i>READY</span>
              </div>
              <div class="w-team-name" :data-size="teamNameTier(view.names.a)" :title="view.names.a">{{ view.names.a }}</div>
            </div>
          </div>

          <div class="w-vs" aria-hidden="true">
            <strong>VS</strong>
          </div>

          <div class="w-side w-side--b">
            <TeamFlag class="w-hero-flag team-flag--b" :name="view.names.b" :src="view.flags.b" />
            <div class="w-side-copy">
              <div class="w-side-kicker-row">
                <span class="w-kicker w-kicker--b">BLUE</span>
                <span v-if="view.ready('b')" class="ready-stamp"><i aria-hidden="true"></i>READY</span>
              </div>
              <div class="w-team-name" :data-size="teamNameTier(view.names.b)" :title="view.names.b">{{ view.names.b }}</div>
            </div>
          </div>
        </div>

        <div v-if="hasAnyRoster" class="w-rosters">
          <section v-for="team in (['a', 'b'] as const)" :key="team" class="w-squad"
            :data-team="team" :data-team-panel="team" :data-density="rosterDensity"
            :aria-label="`${view.names[team]} 队伍完整名单`">
            <header class="w-squad-head">
              <b>{{ team === 'a' ? 'RED' : 'BLUE' }}</b>
              <span v-if="teamRoster(team).length">{{ inRoomCount(team) }} / {{ teamRoster(team).length }}</span>
            </header>

            <div v-if="teamRoster(team).length" class="w-roster-grid waiting-roster-grid"
              :data-density="rosterDensity" :data-count="teamRoster(team).length" :data-roster="team">
              <article v-for="player in teamRoster(team)" :key="player.id"
                class="p-card waiting-player-card"
                :class="{
                  'is-present': player.present,
                  'in-room-a': team === 'a' && player.present,
                  'in-room-b': team === 'b' && player.present,
                }"
                :data-team="team" :data-slot="player.slot" :data-player-id="player.id"
                :data-present="!!player.present" :title="presenceLabel(player)"
                :aria-label="`${view.names[team]}，${displayName(player)}，${tierLabel(player.tier)}，${presenceLabel(player)}`">
                <div class="p-rs-ava p-card-ava">
                  <span class="p-rs-ava-fallback" aria-hidden="true">{{ initial(displayName(player)) }}</span>
                  <img v-if="player.osuId != null" :src="avatarUrl(player)"
                    :alt="`${displayName(player)} 的 osu! 头像`" @error="hideBroken">
                </div>
                <div class="p-card-copy">
                  <RosterPlayerName class="p-card-name" :text="displayName(player)" />
                  <div v-if="player.tier != null" class="p-card-sub">
                    <TierBadge :tier="player.tier" />
                  </div>
                </div>
              </article>
            </div>
          </section>
        </div>
      </div>
    </div>
  </section>
</template>
