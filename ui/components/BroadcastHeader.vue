<script setup lang="ts">
import { computed } from 'vue';
import ScoreCounter from './ScoreCounter.vue';
import { vEmphasize } from '../motion';
import { useOverlay } from '../useOverlay';
import { modColorStyle } from '../modColors';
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
    return { team: 'neutral' as const, headline: 'WARM-UP' };
  }
  if (displayedScene.value === 'pause') {
    return { team: 'neutral' as const, headline: 'MATCH PAUSED' };
  }
  const active = session.value?.activePick;
  const activeEntry = active ? view.value.pool.find(e => e.id === active.entryId) || null : null;
  if (activeEntry) {
    if (activeEntry.mod === 'TB') {
      return { team: 'neutral' as const, headline: 'TIEBREAKER' };
    }
    return { team: 'neutral' as const, headline: 'READY' };
  }
  if (view.value.matchPointTeam === 'tb') {
    return { team: 'tb' as const, headline: 'TIEBREAKER' };
  }
  const turn = view.value.bpCurrent;
  if (turn) {
    return {
      team: turn.team,
      headline: turn.kind === 'ban' ? 'BAN PHASE' : 'PICK PHASE',
    };
  }
  if (view.value.matchPointTeam === 'a' || view.value.matchPointTeam === 'b') {
    return { team: view.value.matchPointTeam, headline: 'MATCH POINT' };
  }
  const round = String(view.value.roundNumber).padStart(2, '0');
  return { team: 'neutral' as const, headline: `MAP ${round}` };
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

const showFirstAction = computed(() => displayedScene.value !== 'playing');

const teamBansDense = (team: 'a' | 'b') => {
  const exCount = view.value.exEnabled ? (view.value.ex && state.exTeam === team ? 2 : 1) : 0;
  return view.value.banCount >= 4 || (view.value.banCount >= 3 && exCount >= 2);
};

const MAX_TIMELINE_RESULTS = 11;

const readyTimeline = computed(() => {
  const all = view.value.recapRounds;
  const overflow = Math.max(0, all.length - MAX_TIMELINE_RESULTS);
  const completed = overflow > 0 ? all.slice(overflow) : all;

  const totalCount = completed.length + (overflow > 0 ? 1 : 0);
  const density = totalCount >= 10 ? 'compact' : totalCount >= 7 ? 'medium' : 'roomy';

  let stakesTag: { text: string; tone: 'a' | 'b' | 'tb' | 'ex' } | null = null;
  if (!view.value.warmup) {
    if (view.value.ex && (state.exTeam === 'a' || state.exTeam === 'b')) {
      stakesTag = { text: `EX · ${view.value.names[state.exTeam]}`, tone: 'ex' };
    } else if (view.value.matchPointTeam === 'tb') {
      stakesTag = { text: 'TIEBREAKER', tone: 'tb' };
    } else if (view.value.matchPointTeam === 'a' || view.value.matchPointTeam === 'b') {
      stakesTag = { text: `MATCH POINT · ${view.value.names[view.value.matchPointTeam]}`, tone: view.value.matchPointTeam };
    }
  }

  return {
    overflow,
    completed,
    density,
    stakesTag,
  };
});
</script>

<template>
  <header class="broadcast-header broadcast-header--flags p-score-ribbon" :data-warmup="view.warmup ? 'true' : undefined" :data-playing-lead="playingLead" aria-label="底部主比分台">
    <section class="team-block team-block--a" :class="{ 'is-leading': playingLead === 'a', 'is-trailing': playingLead === 'b' }" :aria-label="`左队（RED）：${view.names.a}`">
      <div class="p-t-id">
        <TeamFlag :name="view.names.a" :src="view.flags.a" />
        <div class="p-t-identity">
          <div class="p-t-name-row">
            <TeamNameMarquee :name="view.names.a" />
            <span v-if="showFirstAction && (state.pickFirst === 'a' || state.banFirst === 'a')" class="p-t-first-badges">
              <span v-if="state.pickFirst === 'a'" class="mappool-first-action" data-first-action="pick" title="1ST PICK">1P</span>
              <span v-if="state.banFirst === 'a'" class="mappool-first-action" data-first-action="ban" title="1ST BAN">1B</span>
            </span>
          </div>
          <div class="header-bans header-bans--a" :data-dense="teamBansDense('a') ? '1' : undefined" data-header-bans="a" role="group" :aria-label="`${view.names.a}${view.banCount > 0 ? ' 禁用' : ''}${view.exEnabled ? '与 EX 状态' : '状态'}`">
            <span v-if="view.banCount > 0" class="ban-group">
              <span class="ban-label">
                <svg class="ban-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <circle cx="8" cy="8" r="6" />
                  <line x1="3.8" y1="3.8" x2="12.2" y2="12.2" />
                </svg>
                <span>BAN</span>
              </span>
              <span class="ban-badges">
                <span v-for="n in view.banCount" :key="n" class="ban-index" :class="{ 'ban-index--empty': !banBadge('a', n - 1) }" :style="banBadgeStyle('a', n - 1)" :data-ban-slot-view="`a${n - 1}`" :data-ban-label="view.banText('a', n - 1)" :aria-label="`Ban ${n} ${view.banText('a', n - 1)}`" :title="view.banText('a', n - 1)">{{ banBadgeText('a', n - 1) }}</span>
              </span>
            </span>
            <span v-if="view.exEnabled" class="ex-counter">EX <b data-ex-remaining="a">{{ state.exA }}</b></span>
            <span v-if="view.exEnabled && view.ex && state.exTeam === 'a'" class="map-ex-mark" data-mappool-ex data-ex-team="a" title="EX ACTIVE">EX ON</span>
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

      <div v-show="displayedScene === 'playing' && !roomTotals" class="p-chase-ready"
        :data-density="readyTimeline.density"
        :data-has-history="!view.warmup && readyTimeline.completed.length > 0 ? '1' : '0'"
        :data-has-timer="view.bpTimer ? '1' : '0'"
        aria-label="备战状态与战况">
        <div v-if="readyTimeline.stakesTag && (!view.bpTimer || readyTimeline.completed.length === 0)" class="p-tl-head">
          <span class="p-tl-stake" :data-tone="readyTimeline.stakesTag.tone">{{ readyTimeline.stakesTag.text }}</span>
        </div>

        <div v-if="!view.warmup && readyTimeline.completed.length > 0" class="p-tl-track">
          <span v-if="readyTimeline.overflow > 0" class="p-tl-overflow" :title="`已省略最早 ${readyTimeline.overflow} 图`">+{{ readyTimeline.overflow }}</span>
          <div v-for="item in readyTimeline.completed" :key="item.id" class="p-tl-node"
            :data-winner="item.winner || 'draw'" :style="modColorStyle(item.mod)"
            :title="`M${item.order} ${item.label}${item.marginText ? ` · ${item.marginText}` : ''}`">
            <div class="p-tl-node-top">
              <strong class="p-tl-node-slot">{{ item.label }}</strong>
              <span v-if="item.exTeam" class="p-tl-node-ex" :data-team="item.exTeam">EX</span>
            </div>
            <div class="p-tl-node-win">
              <span>{{ item.marginText || (item.winner === 'a' ? 'RED' : item.winner === 'b' ? 'BLUE' : 'DRAW') }}</span>
            </div>
          </div>
        </div>

        <div v-if="view.bpTimer" class="p-ready-timer" :data-urgent="view.bpTimer.urgent ? '1' : '0'" :data-expired="view.bpTimer.expired ? '1' : '0'">
          <span v-if="readyTimeline.stakesTag && readyTimeline.completed.length > 0" class="p-tl-stake" :data-tone="readyTimeline.stakesTag.tone">{{ readyTimeline.stakesTag.text }}</span>
          <div class="p-ready-timer-bar">
            <span class="p-ready-timer-fill" :style="{ width: `${Math.round(view.bpTimer.progress * 1000) / 10}%` }"></span>
          </div>
          <strong class="p-ready-timer-clock">{{ view.bpTimer.clock }}</strong>
        </div>
      </div>

      <div v-show="displayedScene !== 'playing'" class="p-turn-cue" :data-team="centerCue.team" :data-has-timer="view.bpTimer ? '1' : '0'" aria-hidden="true">
        <div class="p-turn-main">
          <span class="p-turn-wing p-turn-wing--left">
            <svg v-if="centerCue.team === 'a'" class="p-turn-chevron p-turn-chevron--left" viewBox="0 0 28 36" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
              <polyline points="21,4 7,18 21,32" />
            </svg>
          </span>
          <strong class="p-turn-head">{{ centerCue.headline }}</strong>
          <span class="p-turn-wing p-turn-wing--right">
            <svg v-if="centerCue.team === 'b'" class="p-turn-chevron p-turn-chevron--right" viewBox="0 0 28 36" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
              <polyline points="7,4 21,18 7,32" />
            </svg>
          </span>
        </div>

        <div v-if="view.bpTimer" class="p-turn-timer" :data-urgent="view.bpTimer.urgent ? '1' : '0'" :data-expired="view.bpTimer.expired ? '1' : '0'">
          <div class="p-turn-timer-bar">
            <span class="p-turn-timer-fill" :style="{ width: `${Math.round(view.bpTimer.progress * 1000) / 10}%` }"></span>
          </div>
          <strong class="p-turn-timer-clock">{{ view.bpTimer.clock }}</strong>
        </div>

        <div v-else-if="centerCue.team !== 'neutral'" class="p-turn-rail">
          <span class="p-turn-rail-fill"></span>
          <span class="p-turn-rail-mid"></span>
        </div>
      </div>
    </section>

    <section class="team-block team-block--b" :class="{ 'is-leading': playingLead === 'b', 'is-trailing': playingLead === 'a' }" :aria-label="`右队（BLUE）：${view.names.b}`">
      <div class="p-t-id">
        <TeamFlag :name="view.names.b" :src="view.flags.b" />
        <div class="p-t-identity">
          <div class="p-t-name-row">
            <TeamNameMarquee :name="view.names.b" />
            <span v-if="showFirstAction && (state.pickFirst === 'b' || state.banFirst === 'b')" class="p-t-first-badges">
              <span v-if="state.pickFirst === 'b'" class="mappool-first-action" data-first-action="pick" title="1ST PICK">1P</span>
              <span v-if="state.banFirst === 'b'" class="mappool-first-action" data-first-action="ban" title="1ST BAN">1B</span>
            </span>
          </div>
          <div class="header-bans header-bans--b" :data-dense="teamBansDense('b') ? '1' : undefined" data-header-bans="b" role="group" :aria-label="`${view.names.b}${view.banCount > 0 ? ' 禁用' : ''}${view.exEnabled ? '与 EX 状态' : '状态'}`">
            <span v-if="view.banCount > 0" class="ban-group">
              <span class="ban-label">
                <svg class="ban-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <circle cx="8" cy="8" r="6" />
                  <line x1="3.8" y1="3.8" x2="12.2" y2="12.2" />
                </svg>
                <span>BAN</span>
              </span>
              <span class="ban-badges">
                <span v-for="n in view.banCount" :key="n" class="ban-index" :class="{ 'ban-index--empty': !banBadge('b', n - 1) }" :style="banBadgeStyle('b', n - 1)" :data-ban-slot-view="`b${n - 1}`" :data-ban-label="view.banText('b', n - 1)" :aria-label="`Ban ${n} ${view.banText('b', n - 1)}`" :title="view.banText('b', n - 1)">{{ banBadgeText('b', n - 1) }}</span>
              </span>
            </span>
            <span v-if="view.exEnabled" class="ex-counter">EX <b data-ex-remaining="b">{{ state.exB }}</b></span>
            <span v-if="view.exEnabled && view.ex && state.exTeam === 'b'" class="map-ex-mark" data-mappool-ex data-ex-team="b" title="EX ACTIVE">EX ON</span>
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
