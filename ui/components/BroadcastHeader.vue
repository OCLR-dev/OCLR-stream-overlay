<script setup lang="ts">
import { computed } from 'vue';
import ScoreCounter from './ScoreCounter.vue';
import { vEmphasize } from '../motion';
import { useOverlay } from '../useOverlay';
import { modColorStyle } from '../modColors';
import { displaySlotLabel } from '../poolDisplay';
import { scoreDifference } from '../scoreDifference';
import TeamFlag from './TeamFlag.vue';
import TeamNameMarquee from './TeamNameMarquee.vue';
import MapWinBanner from './MapWinBanner.vue';

const { state, session, displayedScene, view, motionScope, motionReady, roomTotals, scoreMotion, scoreScope } = useOverlay();

const seriesScore = (team: 'a' | 'b') => view.value.series[team] ?? '—';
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

const centerCue = computed(() => {
  if (view.value.warmup) {
    return { team: 'neutral' as const, kicker: 'WARM-UP MODE', headline: '热身中', slot: null as string | null, modStyle: undefined };
  }
  if (displayedScene.value === 'pause') {
    return { team: 'neutral' as const, kicker: 'TECHNICAL / TACTICAL', headline: 'MATCH PAUSED', slot: null as string | null, modStyle: undefined };
  }
  const active = session.value?.activePick;
  const activeEntry = active ? view.value.pool.find(e => e.id === active.entryId) || null : null;
  if (activeEntry) {
    const slot = displaySlotLabel(activeEntry, view.value.pool);
    if (activeEntry.mod === 'TB') {
      return { team: 'tb' as const, kicker: 'NEXT MAP · 决胜图', headline: 'TIEBREAKER', slot, modStyle: modColorStyle('TB') };
    }
    const team = active?.team === 'b' ? 'b' as const : 'a' as const;
    return {
      team,
      kicker: 'NEXT MAP · 已选定',
      headline: team === 'a' ? 'RED PICK' : 'BLUE PICK',
      slot,
      modStyle: modColorStyle(activeEntry.mod),
    };
  }
  if (view.value.matchPointTeam === 'tb') {
    return { team: 'tb' as const, kicker: 'FINAL DECIDER', headline: 'TIEBREAKER', slot: null as string | null, modStyle: undefined };
  }
  const turn = view.value.bpCurrent;
  if (turn) {
    const team = turn.team;
    const isBan = turn.kind === 'ban';
    return {
      team,
      kicker: isBan ? 'BAN PHASE · 轮到禁用' : 'PICK PHASE · 轮到选图',
      headline: team === 'a' ? (isBan ? 'RED BANNING' : 'RED PICKING') : (isBan ? 'BLUE BANNING' : 'BLUE PICKING'),
      slot: null as string | null,
      modStyle: undefined,
    };
  }
  if (view.value.matchPointTeam === 'a' || view.value.matchPointTeam === 'b') {
    const team = view.value.matchPointTeam;
    return {
      team,
      kicker: 'SERIES DECIDER',
      headline: 'MATCH POINT',
      slot: null as string | null,
      modStyle: undefined,
    };
  }
  const round = String(view.value.roundNumber).padStart(2, '0');
  return { team: 'neutral' as const, kicker: 'MAPPOOL', headline: `MAP ${round}`, slot: null as string | null, modStyle: undefined };
});

const scoreBar = computed(() => scoreDifference(view.value.scoreA, view.value.scoreB));

const playingLead = computed<'a' | 'b' | 'equal' | 'none'>(() => {
  if (!roomTotals.value || !view.value.showPlayingScores) return 'none';
  const { delta } = scoreBar.value;
  if (delta === null) return 'none';
  if (delta === 0) return 'equal';
  return delta > 0 ? 'a' : 'b';
});

const scorePosition = computed(() => `${50 + scoreBar.value.scale * 50}%`);

const pipTier = computed(() => {
  const target = view.value.meta.target;
  if (target > 9) return 'compact';
  if (target >= 8) return 'xs';
  if (target >= 6) return 'sm';
  return 'md';
});

const seriesProgressPct = (team: 'a' | 'b') => {
  const target = view.value.meta.target;
  if (target <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((view.value.series[team] ?? 0) / target) * 100)));
};

const teamBansDense = (team: 'a' | 'b') => {
  const firstCount = (state.pickFirst === team ? 1 : 0) + (state.banFirst === team ? 1 : 0);
  const exCount = view.value.exEnabled ? (view.value.ex && state.exTeam === team ? 2 : 1) : 0;
  return view.value.banCount >= 3 ||
    (view.value.banCount >= 2 && firstCount + exCount >= 2) ||
    (view.value.banCount >= 1 && firstCount + exCount >= 3);
};

const compactFirstLabel = (team: 'a' | 'b') =>
  view.value.banCount >= 3 ||
  (state.pickFirst === team && state.banFirst === team && (view.value.banCount >= 2 || view.value.exEnabled));
</script>

<template>
  <header class="broadcast-header broadcast-header--flags p-score-ribbon" :data-warmup="view.warmup ? 'true' : undefined" :data-playing-lead="playingLead" aria-label="底部主比分台">
    <section class="team-block team-block--a" :class="{ 'is-leading': playingLead === 'a', 'is-trailing': playingLead === 'b' }" :aria-label="`左队（RED）：${view.names.a}`">
      <div class="p-t-id">
        <TeamFlag :name="view.names.a" />
        <div class="p-t-identity">
          <TeamNameMarquee :name="view.names.a" />
          <div class="header-bans header-bans--a" :data-dense="teamBansDense('a') ? '1' : undefined" data-header-bans="a" role="group" :aria-label="`${view.names.a} 先手${view.banCount > 0 ? '、禁用' : ''}${view.exEnabled ? '与 EX 状态' : '状态'}`">
            <span v-if="view.banCount > 0" class="ban-group">
              <span class="ban-label">BAN</span>
              <span class="ban-badges">
                <span v-for="n in view.banCount" :key="n" class="ban-index" :class="{ 'ban-index--empty': !banBadge('a', n - 1) }" :style="banBadgeStyle('a', n - 1)" :data-ban-slot-view="`a${n - 1}`" :data-ban-label="view.banText('a', n - 1)" :aria-label="`Ban ${n} ${view.banText('a', n - 1)}`" :title="view.banText('a', n - 1)">{{ banBadgeText('a', n - 1) }}</span>
              </span>
            </span>
            <span v-if="state.pickFirst === 'a'" class="mappool-first-action" data-first-action="pick" title="1ST PICK">{{ compactFirstLabel('a') ? '1P' : '1ST PICK' }}</span>
            <span v-if="state.banFirst === 'a'" class="mappool-first-action" data-first-action="ban" title="1ST BAN">{{ compactFirstLabel('a') ? '1B' : '1ST BAN' }}</span>
            <span v-if="view.exEnabled" class="ex-counter">EX <b data-ex-remaining="a">{{ state.exA }}</b></span>
            <span v-if="view.exEnabled && view.ex && state.exTeam === 'a'" class="map-ex-mark" data-mappool-ex data-ex-team="a" title="EX 开启">{{ teamBansDense('a') ? 'EX开' : 'EX 开启' }}</span>
          </div>
        </div>
      </div>

      <div v-if="!view.warmup" class="p-t-scorebox">
        <div class="header-score-line">
          <strong class="header-score header-score--series is-visible" :id="roomTotals ? undefined : 'scoreValueA'" data-score-source="series" :aria-label="`系列赢图 ${seriesScore('a')}`">
            <span v-emphasize="{ value: seriesScore('a'), scope: `${motionScope}:series`, enabled: motionReady }">{{ seriesScore('a') }}</span>
          </strong>
        </div>
        <div class="series-row">
          <span v-if="pipTier !== 'compact'" class="win-stars" :data-pip-size="pipTier" data-series-stars="a" :aria-label="view.series.a === null ? '赢图未知' : `已赢 ${view.series.a} 图`"><i v-for="n in view.meta.target" :key="n" v-emphasize="{ value: n <= (view.series.a ?? 0), scope: `${motionScope}:${view.meta.target}`, enabled: motionReady && view.series.a !== null, kind: 'pip' }" class="win-pip" :class="{ 'is-filled': n <= (view.series.a ?? 0) }" aria-hidden="true"></i></span>
          <span v-else class="win-stars win-stars--compact" data-pip-size="compact" data-series-stars="a" :aria-label="view.series.a === null ? '赢图未知' : `已赢 ${view.series.a} / ${view.meta.target} 图`"><span class="win-bar" aria-hidden="true"><i :style="{ width: `${seriesProgressPct('a')}%` }"></i></span><small>/ {{ view.meta.target }}</small></span>
        </div>
      </div>
    </section>

    <section class="event-block p-lead-center" :data-mode="displayedScene === 'playing' ? 'playing' : 'series'" :style="{ '--score-position': scorePosition }">
      <div v-show="roomTotals" class="p-chase-scores" :data-lead="playingLead" :aria-hidden="!roomTotals">
        <span class="p-chase-mid" aria-hidden="true"></span>
        <strong class="p-chase-score p-chase-score--a" :class="{ 'is-leading': playingLead === 'a', 'is-trailing': playingLead === 'b' }" :data-long="view.scoreA.length >= 10 ? '1' : undefined"
          :id="roomTotals ? 'scoreValueA' : undefined" data-score-source="room" :aria-label="`左队本图实时队分 ${view.scoreA}`">
          <ScoreCounter :value="view.scoreA" :scope="scoreScope" :enabled="scoreMotion" />
        </strong>
        <strong class="p-chase-score p-chase-score--b" :class="{ 'is-leading': playingLead === 'b', 'is-trailing': playingLead === 'a' }" :data-long="view.scoreB.length >= 10 ? '1' : undefined"
          :id="roomTotals ? 'scoreValueB' : undefined" data-score-source="room" :aria-label="`右队本图实时队分 ${view.scoreB}`">
          <ScoreCounter :value="view.scoreB" :scope="scoreScope" :enabled="scoreMotion" />
        </strong>
      </div>

      <div v-show="displayedScene === 'playing' && !roomTotals" class="p-chase-ready" aria-hidden="true">
        <span>—</span>
        <small>READY</small>
        <span>—</span>
      </div>

      <div v-show="displayedScene !== 'playing'" class="p-turn-cue" :data-team="centerCue.team" aria-hidden="true">
        <span class="p-turn-kicker">{{ centerCue.kicker }}</span>
        <div class="p-turn-main">
          <span v-if="centerCue.team === 'a'" class="p-turn-arrow">◀</span>
          <span v-if="centerCue.slot" class="p-turn-slot" :style="centerCue.modStyle">{{ centerCue.slot }}</span>
          <strong class="p-turn-head">{{ centerCue.headline }}</strong>
          <span v-if="centerCue.team === 'b'" class="p-turn-arrow">▶</span>
        </div>
        <div v-if="centerCue.team !== 'neutral'" class="p-turn-rail">
          <span class="p-turn-rail-fill"></span>
          <span class="p-turn-rail-mid"></span>
        </div>
      </div>
    </section>

    <section class="team-block team-block--b" :class="{ 'is-leading': playingLead === 'b', 'is-trailing': playingLead === 'a' }" :aria-label="`右队（BLUE）：${view.names.b}`">
      <div class="p-t-id">
        <TeamFlag :name="view.names.b" />
        <div class="p-t-identity">
          <TeamNameMarquee :name="view.names.b" />
          <div class="header-bans header-bans--b" :data-dense="teamBansDense('b') ? '1' : undefined" data-header-bans="b" role="group" :aria-label="`${view.names.b} 先手${view.banCount > 0 ? '、禁用' : ''}${view.exEnabled ? '与 EX 状态' : '状态'}`">
            <span v-if="view.banCount > 0" class="ban-group">
              <span class="ban-label">BAN</span>
              <span class="ban-badges">
                <span v-for="n in view.banCount" :key="n" class="ban-index" :class="{ 'ban-index--empty': !banBadge('b', n - 1) }" :style="banBadgeStyle('b', n - 1)" :data-ban-slot-view="`b${n - 1}`" :data-ban-label="view.banText('b', n - 1)" :aria-label="`Ban ${n} ${view.banText('b', n - 1)}`" :title="view.banText('b', n - 1)">{{ banBadgeText('b', n - 1) }}</span>
              </span>
            </span>
            <span v-if="state.pickFirst === 'b'" class="mappool-first-action" data-first-action="pick" title="1ST PICK">{{ compactFirstLabel('b') ? '1P' : '1ST PICK' }}</span>
            <span v-if="state.banFirst === 'b'" class="mappool-first-action" data-first-action="ban" title="1ST BAN">{{ compactFirstLabel('b') ? '1B' : '1ST BAN' }}</span>
            <span v-if="view.exEnabled" class="ex-counter">EX <b data-ex-remaining="b">{{ state.exB }}</b></span>
            <span v-if="view.exEnabled && view.ex && state.exTeam === 'b'" class="map-ex-mark" data-mappool-ex data-ex-team="b" title="EX 开启">{{ teamBansDense('b') ? 'EX开' : 'EX 开启' }}</span>
          </div>
        </div>
      </div>

      <div v-if="!view.warmup" class="p-t-scorebox">
        <div class="header-score-line">
          <strong class="header-score header-score--series is-visible" :id="roomTotals ? undefined : 'scoreValueB'" data-score-source="series" :aria-label="`系列赢图 ${seriesScore('b')}`">
            <span v-emphasize="{ value: seriesScore('b'), scope: `${motionScope}:series`, enabled: motionReady }">{{ seriesScore('b') }}</span>
          </strong>
        </div>
        <div class="series-row">
          <span v-if="pipTier !== 'compact'" class="win-stars" :data-pip-size="pipTier" data-series-stars="b" :aria-label="view.series.b === null ? '赢图未知' : `已赢 ${view.series.b} 图`"><i v-for="n in view.meta.target" :key="n" v-emphasize="{ value: n <= (view.series.b ?? 0), scope: `${motionScope}:${view.meta.target}`, enabled: motionReady && view.series.b !== null, kind: 'pip' }" class="win-pip" :class="{ 'is-filled': n <= (view.series.b ?? 0) }" aria-hidden="true"></i></span>
          <span v-else class="win-stars win-stars--compact" data-pip-size="compact" data-series-stars="b" :aria-label="view.series.b === null ? '赢图未知' : `已赢 ${view.series.b} / ${view.meta.target} 图`"><span class="win-bar" aria-hidden="true"><i :style="{ width: `${seriesProgressPct('b')}%` }"></i></span><small>/ {{ view.meta.target }}</small></span>
        </div>
      </div>
    </section>

    <MapWinBanner v-if="!view.warmup" />
  </header>
</template>
