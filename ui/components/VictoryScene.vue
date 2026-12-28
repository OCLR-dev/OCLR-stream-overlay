<script setup lang="ts">
import { computed } from 'vue';
import { vEmphasize } from '../motion';
import { useOverlay } from '../useOverlay';
import { modColorStyle } from '../modColors';
import RosterPlayerName from './RosterPlayerName.vue';
import TeamFlag from './TeamFlag.vue';
import TierBadge from './TierBadge.vue';
import {
  realRosterMembers,
  winnerHeadlineTier,
  type VictoryRecapItem,
} from '../victoryDisplay';
import type { RosterMember, Team } from '../model';

const { state, displayedScene, view, motionScope } = useOverlay();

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
const winnerRoster = computed(() => (view.value.winnerTeam ? teamRoster(view.value.winnerTeam) : []));
const dualHasAnyRoster = computed(() => teamRoster('a').length > 0 || teamRoster('b').length > 0);
const is1v1Winner = computed(() => state.mode === '1v1' && winnerRoster.value.length === 1);
const winner1v1Player = computed(() => (is1v1Winner.value ? winnerRoster.value[0]! : null));
const hasSquadPanel = computed(() => !is1v1Winner.value && winnerRoster.value.length > 0);

const showRecap = computed(() => view.value.showVictoryRecap && view.value.recapRounds.length > 0);
const dualColRecap = computed(() => view.value.recapRounds.length > 12);
const recapSplit = computed(() => {
  const rounds = view.value.recapRounds;
  const mid = Math.ceil(rounds.length / 2);
  return { left: rounds.slice(0, mid), right: rounds.slice(mid) };
});

const squadCols = computed(() => {
  const maxCols = showRecap.value ? 3 : 4;
  return Math.max(1, Math.min(winnerRoster.value.length, maxCols));
});
const squadCompact = computed(() => winnerRoster.value.length > (showRecap.value ? 6 : 8));

const dualMaxRoster = computed(() => Math.max(teamRoster('a').length, teamRoster('b').length));
const dualIs1v1 = computed(() => state.mode === '1v1' && dualHasAnyRoster.value && dualMaxRoster.value <= 1);
const dualDensity = computed<'spacious' | 'double' | 'triple'>(() => {
  if (dualMaxRoster.value <= 4) return 'spacious';
  if (dualMaxRoster.value <= 10) return 'double';
  return 'triple';
});

const loserTeam = computed<Team | null>(() => {
  if (!view.value.winnerTeam) return null;
  return view.value.winnerTeam === 'a' ? 'b' : 'a';
});
const loserName = computed(() => (loserTeam.value ? view.value.names[loserTeam.value] : ''));
const winnerTitleSize = computed(() => winnerHeadlineTier(view.value.winner || ''));
const teamNameTier = (name: string) => winnerHeadlineTier(name || '');

const recapTooltip = (item: VictoryRecapItem) => {
  const pickText = item.mod === 'TB' ? '决胜图 TB' : item.pickedBy ? `${view.value.names[item.pickedBy]} Pick` : 'Pick 未知';
  const winText = item.winner ? `${view.value.names[item.winner]} 胜` : '本图平局';
  const exText = item.exTeam ? ` · EX（${view.value.names[item.exTeam]}）` : '';
  const margin = item.marginText ? ` · 分差 ${item.marginText}` : '';
  const mapTitle = item.title ? ` · ${item.title}` : '';
  return `#${item.order} ${item.label}${mapTitle}｜${pickText} → ${winText}${exText}${margin}`;
};

const formatDisplayMargin = (text: string | null) => {
  if (!text) return '—';
  return text === '平分' ? 'EVEN' : text;
};

const orderTags = (team: Team) => {
  const tags: string[] = [];
  if (state.pickFirst === team) tags.push('1ST PICK');
  if (state.banFirst === team) tags.push('1ST BAN');
  return tags;
};
</script>

<template>
  <section
    class="scene victory-scene"
    :class="{ 'is-active': displayedScene === 'victory' }"
    :inert="displayedScene !== 'victory'"
    :aria-hidden="displayedScene !== 'victory'"
    data-scene-panel="victory"
    aria-label="全场结算"
  >
    <div
      class="scene-body victory-body victory-stage"
      :data-winner-side="view.winnerTeam || (view.drawnExhibition ? 'draw' : 'pending')"
      :data-championship="view.isChampionship ? '1' : '0'"
    >
      <!-- Mode A: Confirmed Winner / Champion — Charcoal Monolith + Compact Squad (+ Optional Scorecard) -->
      <div
        v-if="view.winnerTeam"
        class="v-layout"
        :class="{
          'no-recap': !showRecap,
          'is-solo-monolith': !showRecap && !hasSquadPanel,
        }"
      >
        <div class="v-left">
          <section
            class="v-monolith"
            :class="{ 'is-expanded': !hasSquadPanel }"
            :data-team="view.winnerTeam"
            :data-championship="view.isChampionship ? '1' : '0'"
            v-emphasize="{ value: [view.winnerTeam, view.winner], scope: motionScope, enabled: displayedScene === 'victory', kind: 'winner' }"
          >
            <div class="v-m-top">
              <span v-if="view.isChampionship" class="v-champ-stamp">CHAMPION</span>
              <span v-else class="v-kicker">SERIES WINNER</span>
            </div>

            <div class="v-m-identity">
              <template v-if="winner1v1Player">
                <div class="p-rs-ava v-m-ava-1v1">
                  <span class="p-rs-ava-fallback" aria-hidden="true">{{ initial(displayName(winner1v1Player)) }}</span>
                  <img v-if="winner1v1Player.osuId != null" :src="avatarUrl(winner1v1Player)"
                    :alt="`${displayName(winner1v1Player)} 的 osu! 头像`" @error="hideBroken">
                </div>
                <div class="v-m-name-wrap">
                  <h3 class="v-m-name" :data-size="winnerTitleSize" :title="view.winner || ''">{{ view.winner }}</h3>
                  <div v-if="winner1v1Player.tier != null" class="v-m-1v1-sub">
                    <TierBadge :tier="winner1v1Player.tier" />
                  </div>
                </div>
              </template>
              <template v-else>
                <TeamFlag class="v-m-flag" :class="`team-flag--${view.winnerTeam}`" :name="view.winner || ''" :src="view.winnerTeam ? view.flags[view.winnerTeam] : null" />
                <div class="v-m-name-wrap">
                  <h3 class="v-m-name" :data-size="winnerTitleSize" :title="view.winner || ''">{{ view.winner }}</h3>
                </div>
              </template>
            </div>

            <div v-if="!view.warmup" class="v-m-score-band" data-victory-scoreboard>
              <div class="v-big-score">
                <b :class="{ 'is-win': view.winnerTeam === 'a' }">{{ view.series.a ?? '—' }}</b>
                <i aria-hidden="true">—</i>
                <b :class="{ 'is-win': view.winnerTeam === 'b' }">{{ view.series.b ?? '—' }}</b>
              </div>
              <div v-if="loserName" class="v-opponent">
                <small>VS</small>
                <div class="v-opponent-row">
                  <TeamFlag class="v-opp-flag" :name="loserName" :src="loserTeam ? view.flags[loserTeam] : null" decorative />
                  <strong :title="loserName">{{ loserName }}</strong>
                </div>
              </div>
            </div>
          </section>

          <section v-if="hasSquadPanel" class="v-squad" :data-team="view.winnerTeam" data-victory-roster
            :aria-label="`${view.winner} 获胜阵容`">
            <header class="v-squad-head">
              <b>{{ view.isChampionship ? 'CHAMPION SQUAD' : 'WINNING SQUAD' }}</b>
              <span>{{ winnerRoster.length }} {{ winnerRoster.length === 1 ? 'PLAYER' : 'PLAYERS' }}</span>
            </header>
            <div class="v-squad-grid" :data-compact="squadCompact ? '1' : '0'" :style="{ '--sq-cols': squadCols }">
              <article v-for="player in winnerRoster" :key="player.id"
                class="v-sq-row"
                :class="{
                  'is-present': player.present,
                  'in-room-a': view.winnerTeam === 'a' && player.present,
                  'in-room-b': view.winnerTeam === 'b' && player.present,
                }"
                :data-present="!!player.present" :data-team="view.winnerTeam" :data-slot="player.slot">
                <div class="p-rs-ava v-sq-ava">
                  <span class="p-rs-ava-fallback" aria-hidden="true">{{ initial(displayName(player)) }}</span>
                  <img v-if="player.osuId != null" :src="avatarUrl(player)"
                    :alt="`${displayName(player)} 的 osu! 头像`" @error="hideBroken">
                </div>
                <div class="v-sq-copy">
                  <RosterPlayerName class="v-sq-row-name" :text="displayName(player)" />
                </div>
                <TierBadge :tier="player.tier" />
              </article>
            </div>
          </section>
        </div>

        <!-- Optional Right Column: SERIES SCORECARD Map-by-Map Ledger -->
        <aside v-if="showRecap" class="v-ledger" data-victory-recap aria-label="本场逐图战报台账">
          <header class="v-l-head">
            <strong>SERIES SCORECARD</strong>
            <span>{{ view.recapRounds.length }} {{ view.recapRounds.length === 1 ? 'MAP' : 'MAPS' }}</span>
          </header>

          <div v-if="!dualColRecap" class="v-l-colbar" aria-hidden="true">
            <span>#</span>
            <span>PK</span>
            <span>SLOT</span>
            <span>MAP</span>
            <span></span>
            <span>WIN</span>
            <span>DIFF</span>
          </div>

          <div v-if="dualColRecap" class="v-l-rows is-dual-col">
            <div v-for="(col, colIdx) in [recapSplit.left, recapSplit.right]" :key="colIdx" class="v-l-col">
              <div v-for="item in col" :key="item.id" class="v-l-row"
                :class="{ 'win-a': item.winner === 'a', 'win-b': item.winner === 'b', 'win-draw': !item.winner }"
                :title="recapTooltip(item)">
                <span class="v-ord">#{{ String(item.order).padStart(2, '0') }}</span>
                <i class="v-pk" :data-pick="item.mod === 'TB' ? 'tb' : (item.pickedBy || 'none')" aria-hidden="true"></i>
                <span class="v-slot" :style="modColorStyle(item.mod)">{{ item.label }}</span>
                <span class="v-map" :title="item.title || item.label">{{ item.title || item.label }}</span>
                <span class="v-tags">
                  <em v-if="item.exTeam" class="v-tag-ex" :data-team="item.exTeam">EX</em>
                  <em v-if="item.isBreak" class="v-tag-brk">BRK</em>
                </span>
                <span class="v-win" :class="item.winner || 'draw'">
                  {{ item.winner === 'a' ? 'RED' : item.winner === 'b' ? 'BLUE' : 'DRAW' }}
                </span>
                <span class="v-diff">{{ formatDisplayMargin(item.marginText) }}</span>
              </div>
            </div>
          </div>

          <div v-else class="v-l-rows">
            <div v-for="item in view.recapRounds" :key="item.id" class="v-l-row"
              :class="{ 'win-a': item.winner === 'a', 'win-b': item.winner === 'b', 'win-draw': !item.winner }"
              :title="recapTooltip(item)">
              <span class="v-ord">#{{ String(item.order).padStart(2, '0') }}</span>
              <i class="v-pk" :data-pick="item.mod === 'TB' ? 'tb' : (item.pickedBy || 'none')" aria-hidden="true"></i>
              <span class="v-slot" :style="modColorStyle(item.mod)">{{ item.label }}</span>
              <span class="v-map" :title="item.title || item.label">{{ item.title || item.label }}</span>
              <span class="v-tags">
                <em v-if="item.exTeam" class="v-tag-ex" :data-team="item.exTeam">EX</em>
                <em v-if="item.isBreak" class="v-tag-brk">BRK</em>
              </span>
              <span class="v-win" :class="item.winner || 'draw'">
                {{ item.winner === 'a' ? 'RED' : item.winner === 'b' ? 'BLUE' : 'DRAW' }}
              </span>
              <span class="v-diff">{{ formatDisplayMargin(item.marginText) }}</span>
            </div>
          </div>
        </aside>
      </div>

      <!-- Mode B: Pending Confirmation or Exhibition Draw -->
      <div v-else class="v-dual-wrap" :class="{ 'is-compact-center': !dualHasAnyRoster && !showRecap }">
        <div class="v-dual-hero">
          <div class="w-side w-side--a">
            <TeamFlag class="w-hero-flag team-flag--a" :name="view.names.a" :src="view.flags.a" />
            <div class="w-side-copy">
              <span class="w-kicker w-kicker--a">RED</span>
              <div class="w-team-name" :data-size="teamNameTier(view.names.a)" :title="view.names.a">{{ view.names.a }}</div>
            </div>
          </div>

          <div class="v-dh-center" :data-pending="view.drawnExhibition ? '0' : '1'" data-victory-scoreboard>
            <small>{{ view.drawnExhibition ? 'EXHIBITION DRAW' : 'RESULT PENDING' }}</small>
            <div class="v-dh-score">
              <b>{{ view.series.a ?? '—' }}</b>
              <i aria-hidden="true">—</i>
              <b>{{ view.series.b ?? '—' }}</b>
            </div>
          </div>

          <div class="w-side w-side--b">
            <TeamFlag class="w-hero-flag team-flag--b" :name="view.names.b" :src="view.flags.b" />
            <div class="w-side-copy">
              <span class="w-kicker w-kicker--b">BLUE</span>
              <div class="w-team-name" :data-size="teamNameTier(view.names.b)" :title="view.names.b">{{ view.names.b }}</div>
            </div>
          </div>
        </div>

        <div v-if="dualHasAnyRoster" class="w-rosters" :class="{ 'is-dual-1v1': dualIs1v1 }" data-victory-dual-rosters>
          <section v-for="team in (['a', 'b'] as const)" :key="team" class="w-squad"
            :data-team="team" :data-density="dualDensity">
            <header v-if="!dualIs1v1" class="w-squad-head">
              <b>{{ team === 'a' ? 'RED' : 'BLUE' }}</b>
              <span v-if="teamRoster(team).length">{{ teamRoster(team).length }} {{ teamRoster(team).length === 1 ? 'PLAYER' : 'PLAYERS' }}</span>
            </header>
            <div v-if="teamRoster(team).length" class="w-roster-grid" :data-density="dualDensity">
              <article v-for="player in teamRoster(team)" :key="player.id" class="p-card"
                :class="{
                  'is-present': player.present,
                  'in-room-a': team === 'a' && player.present,
                  'in-room-b': team === 'b' && player.present,
                }"
                :data-team="team" :data-present="!!player.present">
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

        <div v-if="showRecap" class="v-dual-recap" data-victory-recap>
          <b>SCORECARD · {{ view.recapRounds.length }} {{ view.recapRounds.length === 1 ? 'MAP' : 'MAPS' }}</b>
          <div class="v-dr-chips">
            <span v-for="item in view.recapRounds" :key="item.id" class="v-dr-chip"
              :data-win="item.winner || 'draw'" :title="recapTooltip(item)">
              <i class="v-pk" :data-pick="item.mod === 'TB' ? 'tb' : (item.pickedBy || 'none')" aria-hidden="true"></i>
              <b :style="modColorStyle(item.mod)">{{ item.label }}</b>
              <i>{{ item.winner === 'a' ? 'RED' : item.winner === 'b' ? 'BLUE' : 'DRAW' }}</i>
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- Optional Post-Match BP Summary Footer (only shown when Ban / Order records exist) -->
    <footer v-if="view.hasVictoryBpSummary" class="scene-footer victory-footer" aria-label="本场先手与禁用摘要">
      <div class="v-bp-foot">
        <div v-for="team in (['a', 'b'] as const)" :key="team" class="v-bp-half" :class="`v-bp-half--${team}`">
          <div class="v-bp-top">
            <strong class="v-bp-team" :title="view.names[team]">{{ view.names[team] }}</strong>
            <div v-if="orderTags(team).length" class="v-bp-orders">
              <span v-for="tag in orderTags(team)" :key="tag" class="v-bp-order-tag">{{ tag }}</span>
            </div>
          </div>
          <div v-if="view.victoryBans(team).length" class="v-bp-bans">
            <span class="v-bp-ban-label">BAN</span>
            <span v-for="slot in view.victoryBans(team)" :key="slot.key"
              class="v-bp-ban-slot" :class="{ 'is-empty': slot.empty }"
              :style="slot.empty ? undefined : modColorStyle(slot.mod)">
              {{ slot.label }}
            </span>
          </div>
        </div>
      </div>
    </footer>
  </section>
</template>
