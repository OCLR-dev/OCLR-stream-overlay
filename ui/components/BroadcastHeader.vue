<script setup lang="ts">
import ScoreCounter from './ScoreCounter.vue';
import { vEmphasize } from '../motion';
import { useOverlay } from '../useOverlay';
import { modColorStyle } from '../modColors';
import TeamFlag from './TeamFlag.vue';
import TeamNameMarquee from './TeamNameMarquee.vue';
import HeaderAmbient from './HeaderAmbient.vue';
import TeamBlockParticles from './TeamBlockParticles.vue';
import MapWinBanner from './MapWinBanner.vue';
import oclrLogo from '../assets/oclr-logo-white.svg';

const { state, view, motionScope, motionReady, session, roomTotals, scoreMotion, scoreScope } = useOverlay();
// Playing crossfades the room total over the series score once both sides have
// arrived; the series value stays beside the win pips as a small gilded number.
// Every other scene keeps only the series score.
const seriesScore = (team: 'a' | 'b') => view.value.series[team] ?? '—';
// Ban/EX status sits under each team title in every scene so the header keeps
// the same two-line structure instead of changing between scenes.
const banBadge = (team: 'a' | 'b', index: number) => view.value.banMap(team, index);
const banBadgeStyle = (team: 'a' | 'b', index: number) => {
  const badge = banBadge(team, index);
  return badge ? modColorStyle(badge.mod) : undefined;
};
const banBadgeText = (team: 'a' | 'b', index: number) => {
  const badge = banBadge(team, index);
  if (!badge) return '?';
  return `${badge.mod}${badge.number || '?'}`;
};
</script>

<template>
  <header class="broadcast-header broadcast-header--flags" :data-warmup="view.warmup ? 'true' : undefined">
    <HeaderAmbient />
    <section class="team-block team-block--a" :aria-label="`左队（RED）：${view.names.a}`">
      <TeamBlockParticles />
      <TeamFlag :name="view.names.a" />
      <TeamNameMarquee :name="view.names.a" />
      <div class="header-bans header-bans--a" data-header-bans="a" role="group" :aria-label="`${view.names.a} 先手${view.banCount > 0 ? '、禁用' : ''}${view.exEnabled ? '与 EX 状态' : '状态'}`">
        <span v-if="view.banCount > 0" class="ban-group">
          <span class="ban-label">禁用：</span>
          <span class="ban-badges">
            <span v-for="n in view.banCount" :key="n" class="ban-index" :class="{ 'ban-index--empty': !banBadge('a', n - 1) }" :style="banBadgeStyle('a', n - 1)" :data-ban-slot-view="`a${n - 1}`" :data-ban-label="view.banText('a', n - 1)" :aria-label="`Ban ${n} ${view.banText('a', n - 1)}`" :title="view.banText('a', n - 1)">{{ banBadgeText('a', n - 1) }}</span>
          </span>
        </span>
        <span v-if="state.pickFirst === 'a'" class="mappool-first-action" data-first-action="pick">先选择</span>
        <span v-if="state.banFirst === 'a'" class="mappool-first-action" data-first-action="ban">先禁用</span>
        <span v-if="view.exEnabled" class="ex-counter">EX 剩余 <b data-ex-remaining="a">{{ state.exA }}</b></span>
        <span v-if="view.exEnabled && view.ex && state.exTeam === 'a'" class="map-ex-mark" data-mappool-ex data-ex-team="a">EX 开启</span>
      </div>
      <div class="header-score-line">
      <span class="header-score-stack">
        <strong v-if="!view.warmup" class="header-score header-score--series" :class="{ 'is-visible': !roomTotals }" :id="roomTotals ? undefined : 'scoreValueA'" data-score-source="series" :aria-hidden="roomTotals" :aria-label="`系列赢图 ${seriesScore('a')}`"><span v-emphasize="{ value: seriesScore('a'), scope: `${motionScope}:series`, enabled: motionReady && !roomTotals }">{{ seriesScore('a') }}</span></strong>
        <strong class="header-score header-score--room" :class="{ 'is-visible': roomTotals }" :id="roomTotals ? 'scoreValueA' : undefined" data-score-source="room" :aria-hidden="!roomTotals" :aria-label="`本图实时队分 ${view.scoreA}`"><ScoreCounter :value="view.scoreA" :scope="scoreScope" :enabled="scoreMotion" /></strong>
      </span>
      </div>
      <div v-if="!view.warmup" class="series-row">
        <span class="series-mini" :class="{ 'is-visible': roomTotals }" data-series-mini="a" :aria-hidden="!roomTotals" :aria-label="`系列赢图 ${seriesScore('a')}`">{{ seriesScore('a') }}</span>
        <span class="win-stars" data-series-stars="a" :aria-label="view.series.a === null ? '赢图未知' : `已赢 ${view.series.a} 图`"><i v-for="n in view.meta.target" :key="n" v-emphasize="{ value: n <= (view.series.a ?? 0), scope: `${motionScope}:${view.meta.target}`, enabled: motionReady && view.series.a !== null, kind: 'pip' }" class="win-pip" :class="{ 'is-filled': n <= (view.series.a ?? 0) }" aria-hidden="true"></i></span>
      </div>
    </section>

    <section class="event-block">
      <div class="event-logo">
        <template v-if="view.isCustom">
          <img v-if="view.logoMode === 'image' && view.logoUrl" class="event-logo-img" :src="view.logoUrl" :alt="view.brand || '赛事 Logo'" decoding="async" />
          <strong v-else-if="view.logoMode !== 'hidden' && view.brand" class="event-title--custom" :title="view.brand">{{ view.brand }}</strong>
        </template>
        <img v-else :src="oclrLogo" alt="OCLR" width="160" height="50" />
      </div>
      <div class="event-meta">
        <strong data-stage-label>{{ view.warmup ? 'Warm-up' : view.meta.label }}</strong>
      </div>
    </section>

    <section class="team-block team-block--b" :aria-label="`右队（BLUE）：${view.names.b}`">
      <TeamBlockParticles />
      <TeamFlag :name="view.names.b" />
      <TeamNameMarquee :name="view.names.b" />
      <div class="header-bans header-bans--b" data-header-bans="b" role="group" :aria-label="`${view.names.b} 先手${view.banCount > 0 ? '、禁用' : ''}${view.exEnabled ? '与 EX 状态' : '状态'}`">
        <span v-if="view.banCount > 0" class="ban-group">
          <span class="ban-label">禁用：</span>
          <span class="ban-badges">
            <span v-for="n in view.banCount" :key="n" class="ban-index" :class="{ 'ban-index--empty': !banBadge('b', n - 1) }" :style="banBadgeStyle('b', n - 1)" :data-ban-slot-view="`b${n - 1}`" :data-ban-label="view.banText('b', n - 1)" :aria-label="`Ban ${n} ${view.banText('b', n - 1)}`" :title="view.banText('b', n - 1)">{{ banBadgeText('b', n - 1) }}</span>
          </span>
        </span>
        <span v-if="state.pickFirst === 'b'" class="mappool-first-action" data-first-action="pick">先选择</span>
        <span v-if="state.banFirst === 'b'" class="mappool-first-action" data-first-action="ban">先禁用</span>
        <span v-if="view.exEnabled" class="ex-counter">EX 剩余 <b data-ex-remaining="b">{{ state.exB }}</b></span>
        <span v-if="view.exEnabled && view.ex && state.exTeam === 'b'" class="map-ex-mark" data-mappool-ex data-ex-team="b">EX 开启</span>
      </div>
      <div class="header-score-line">
      <span class="header-score-stack">
        <strong v-if="!view.warmup" class="header-score header-score--series" :class="{ 'is-visible': !roomTotals }" :id="roomTotals ? undefined : 'scoreValueB'" data-score-source="series" :aria-hidden="roomTotals" :aria-label="`系列赢图 ${seriesScore('b')}`"><span v-emphasize="{ value: seriesScore('b'), scope: `${motionScope}:series`, enabled: motionReady && !roomTotals }">{{ seriesScore('b') }}</span></strong>
        <strong class="header-score header-score--room" :class="{ 'is-visible': roomTotals }" :id="roomTotals ? 'scoreValueB' : undefined" data-score-source="room" :aria-hidden="!roomTotals" :aria-label="`本图实时队分 ${view.scoreB}`"><ScoreCounter :value="view.scoreB" :scope="scoreScope" :enabled="scoreMotion" /></strong>
      </span>
      </div>
      <div v-if="!view.warmup" class="series-row">
        <span class="series-mini" :class="{ 'is-visible': roomTotals }" data-series-mini="b" :aria-hidden="!roomTotals" :aria-label="`系列赢图 ${seriesScore('b')}`">{{ seriesScore('b') }}</span>
        <span class="win-stars" data-series-stars="b" :aria-label="view.series.b === null ? '赢图未知' : `已赢 ${view.series.b} 图`"><i v-for="n in view.meta.target" :key="n" v-emphasize="{ value: n <= (view.series.b ?? 0), scope: `${motionScope}:${view.meta.target}`, enabled: motionReady && view.series.b !== null, kind: 'pip' }" class="win-pip" :class="{ 'is-filled': n <= (view.series.b ?? 0) }" aria-hidden="true"></i></span>
      </div>
    </section>
    <MapWinBanner v-if="!view.warmup" />
  </header>
</template>
