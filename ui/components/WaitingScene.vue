<script setup lang="ts">
import { computed } from 'vue';
import { useOverlay } from '../useOverlay';
import { modColorStyle } from '../modColors';
import { customWaitingPoolRule } from '../poolDisplay';
import type { RosterMember, Team } from '../model';
import { tierLabel } from '../rosterDisplay';
import RosterPlayerName from './RosterPlayerName.vue';
import TierBadge from './TierBadge.vue';

const { state, displayedScene, view, session } = useOverlay();

const poolRule = computed(() => {
  if (view.value.exhibition) return view.value.seriesTarget;
  const current = session.value;
  if (current?.match.custom) return customWaitingPoolRule(current);
  return current || !view.value.shared ? '每队 2 Ban · 决胜图 TB' : '';
});

const specPills = computed(() => {
  const pills: string[] = [state.mode];
  if (view.value.meta.format && view.value.meta.format !== 'BO 待配置') pills.push(view.value.meta.format);
  if (view.value.meta.target > 0) pills.push(`FIRST TO ${view.value.meta.target}`);
  pills.push(`${view.value.banCount} BAN`);
  if (view.value.exEnabled) pills.push('EX RULE');
  if (view.value.fmEzMultiplier > 1) pills.push(`FM EZ ${view.value.fmEzMultiplier}×`);
  return pills;
});

const displayName = (player: RosterMember) =>
  player.placeholder ? '阵容待公布' : player.name?.trim() || (player.osuId != null ? String(player.osuId) : '未知');
const avatarUrl = (player: RosterMember) =>
  player.osuId != null ? `https://a.ppy.sh/${player.osuId}` : 'https://a.ppy.sh/';
const initial = (player: RosterMember) => {
  if (player.placeholder) return String(player.slot).padStart(2, '0');
  const chars = [...displayName(player).replace(/\s+/g, '')];
  return chars.slice(0, 2).join('').toUpperCase() || '?';
};
const hideBroken = (event: Event) => {
  if (event.target instanceof HTMLImageElement) event.target.hidden = true;
};

const teamStatus = (team: Team) => (view.value.ready(team) ? 'ready' : 'waiting');
const teamStatusLabel = (team: Team) => (view.value.ready(team) ? 'READY' : 'WAITING');
const presenceLabel = (player: RosterMember) => (player.present ? 'tosu 已捕获 · 房间内' : 'tosu 未捕获');

const rosterCols = (total: number) => {
  if (total <= 4) return 1;
  if (total <= 10) return 2;
  return 3;
};
const rosterDensity = (total: number) => {
  if (total <= 4) return 'hero';
  if (total <= 8) return 'standard';
  if (total <= 12) return 'compact';
  return 'ultra';
};

const teamMetaLine = (team: Team) => {
  if (!view.value.hasRoster(team)) return `ROSTER PENDING · ${state.mode}`;
  const total = view.value.fullRoster(team).length;
  const inRoom = view.value.presentCount(team);
  return `${total} PLAYER${total === 1 ? '' : 'S'} · ${inRoom} IN LOBBY`;
};

const modOrder = ['NM', 'HD', 'HR', 'DT', 'FM', 'CA', 'TB'];
const poolGroups = computed(() => {
  const buckets = new Map<string, string[]>();
  for (const entry of view.value.pool) {
    const list = buckets.get(entry.mod) || [];
    list.push(entry.label || entry.mod);
    buckets.set(entry.mod, list);
  }
  const ordered = [
    ...modOrder.filter(mod => buckets.has(mod)),
    ...[...buckets.keys()].filter(mod => !modOrder.includes(mod)),
  ];
  return ordered.map(mod => {
    const labels = buckets.get(mod) || [];
    const range = labels.length === 1 ? labels[0]! : `${labels[0]} – ${labels[labels.length - 1]}`;
    return { mod, count: labels.length, labels, range };
  });
});
</script>

<template>
  <section class="scene" :class="{ 'is-active': displayedScene === 'waiting' }" :inert="displayedScene !== 'waiting'"
    :aria-hidden="displayedScene !== 'waiting'" data-scene-panel="waiting" aria-label="等待选手">
    <div class="scene-body waiting-body">
      <div class="p-waiting">
        <!-- Upper Band: Full-Width Editorial Matchup Hero -->
        <div class="p-wait-hero">
          <div class="p-wait-side p-wait-side--a">
            <div class="p-wait-side-top">
              <span class="p-wait-kicker p-wait-kicker--a">RED TEAM</span>
              <span class="p-wait-ready-pill" :data-status="teamStatus('a')">{{ teamStatusLabel('a') }}</span>
            </div>
            <div class="p-wait-team-title" :title="view.names.a">{{ view.names.a }}</div>
            <div class="p-wait-team-meta">{{ teamMetaLine('a') }}</div>
          </div>

          <div class="p-wait-vs-box">
            <small>MATCH PROGRAM</small>
            <strong>VS</strong>
            <div class="p-wait-spec-pills">
              <span v-for="pill in specPills" :key="pill">{{ pill }}</span>
            </div>
          </div>

          <div class="p-wait-side p-wait-side--b">
            <div class="p-wait-side-top">
              <span class="p-wait-kicker p-wait-kicker--b">BLUE TEAM</span>
              <span class="p-wait-ready-pill" :data-status="teamStatus('b')">{{ teamStatusLabel('b') }}</span>
            </div>
            <div class="p-wait-team-title" :title="view.names.b">{{ view.names.b }}</div>
            <div class="p-wait-team-meta">{{ teamMetaLine('b') }}</div>
          </div>
        </div>

        <!-- Lower Band: Dual Catalog Squad Roster Sheets -->
        <div class="p-wait-rosters">
          <section v-for="team in (['a', 'b'] as const)" :key="team" class="p-roster-sheet" :data-team-panel="team"
            :aria-label="`${view.names[team]} 队伍完整名单`">
            <header class="p-rs-head">
              <b>{{ team === 'a' ? 'RED SQUAD // ROSTER' : 'BLUE SQUAD // ROSTER' }}</b>
              <span>{{ view.hasRoster(team) ? `${view.presentCount(team)} / ${view.fullRoster(team).length} IN ROOM` : 'ROSTER PENDING' }}</span>
            </header>

            <div class="p-rs-grid waiting-roster-grid"
              :data-cols="rosterCols(view.fullRoster(team).length)"
              :data-density="rosterDensity(view.fullRoster(team).length)"
              :data-count="view.fullRoster(team).length"
              :data-roster="team">
              <article v-for="(player, idx) in view.fullRoster(team)" :key="player.id"
                class="p-rs-row waiting-player-card"
                :class="{
                  'is-present': player.present,
                  'is-placeholder': player.placeholder,
                  'in-room-a': team === 'a' && player.present,
                  'in-room-b': team === 'b' && player.present,
                }"
                :data-team="team" :data-slot="player.slot" :data-player-id="player.id"
                :data-present="!!player.present" :title="presenceLabel(player)"
                :aria-label="`${view.names[team]}，${displayName(player)}，${tierLabel(player.tier)}，${presenceLabel(player)}`">
                <span class="p-rs-idx">{{ String(idx + 1).padStart(2, '0') }}</span>
                <div class="p-rs-ava">
                  <span class="p-rs-ava-fallback" aria-hidden="true">{{ initial(player) }}</span>
                  <img v-if="!player.placeholder && player.osuId != null" :src="avatarUrl(player)"
                    :alt="`${displayName(player)} 的 osu! 头像`" @error="hideBroken">
                </div>
                <div class="p-rs-copy">
                  <RosterPlayerName class="p-rs-name" :text="displayName(player)" />
                  <div class="p-rs-uid">
                    <template v-if="player.osuId != null">UID {{ player.osuId }}</template>
                    <template v-else-if="player.placeholder">待录入</template>
                    <template v-else>UID —</template>
                  </div>
                </div>
                <div class="p-rs-status">
                  <TierBadge :tier="player.tier" />
                  <span v-if="!player.placeholder" class="p-room-dot">
                    <i aria-hidden="true"></i>{{ player.present ? 'IN ROOM' : 'STANDBY' }}
                  </span>
                </div>
              </article>
            </div>
          </section>
        </div>
      </div>
    </div>

    <footer class="scene-footer waiting-footer" aria-label="本场图池信息">
      <div class="waiting-pool-card p-pool-foot" data-waiting-pool>
        <div class="waiting-pool-head">
          <div class="waiting-pool-title-group">
            <strong class="waiting-pool-name" :title="view.poolName">
              {{ view.poolName }} · {{ view.pool.length ? `共 ${view.pool.length} 张谱面` : '图池待载入' }}
            </strong>
          </div>
          <div class="waiting-pool-badges">
            <span v-if="poolRule" class="waiting-pool-badge">{{ poolRule }}</span>
          </div>
        </div>
        <div v-if="poolGroups.length" class="waiting-pool-mods p-pool-mods" :style="{ '--pool-mod-count': poolGroups.length }">
          <div v-for="group in poolGroups" :key="group.mod" class="waiting-mod-group p-pool-mod" :data-mod="group.mod"
            :style="modColorStyle(group.mod)" :title="group.labels.join(' · ')">
            <b>{{ group.mod }}</b>
            <span>{{ group.count }} 张</span>
          </div>
        </div>
        <div v-else class="waiting-pool-empty">
          <p>尚未载入本场图池 · 请在控制台录入本场图池</p>
        </div>
      </div>
    </footer>
  </section>
</template>
