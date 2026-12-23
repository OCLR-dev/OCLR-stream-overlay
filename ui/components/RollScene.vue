<script setup lang="ts">
import { computed } from 'vue';
import { vEmphasize } from '../motion';
import { useOverlay } from '../useOverlay';
import RosterFooter from './RosterFooter.vue';

const { state, displayedScene, view, motionScope, motionReady } = useOverlay();

const rollVal = (team: 'a' | 'b') => {
  const value = view.value.roll?.[team];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const rollDiff = computed(() => {
  const a = rollVal('a');
  const b = rollVal('b');
  if (a === null || b === null || a === b) return null;
  return { winner: (a > b ? 'a' : 'b') as 'a' | 'b', diff: Math.abs(a - b) };
});

const panelState = (team: 'a' | 'b') => {
  if (!rollDiff.value) return 'even';
  return rollDiff.value.winner === team ? 'higher' : 'lower';
};

const barPercent = (team: 'a' | 'b') => {
  const v = rollVal(team);
  if (v === null) return 0;
  return Math.max(0, Math.min(100, v));
};

const hasOrder = computed(() => state.pickFirst !== 'unknown' || state.banFirst !== 'unknown');
const pickTeam = computed(() => (state.pickFirst === 'a' || state.pickFirst === 'b' ? state.pickFirst : null));
const banTeam = computed(() => (state.banFirst === 'a' || state.banFirst === 'b' ? state.banFirst : null));
const orderLocked = computed(() => Boolean(pickTeam.value && (banTeam.value || view.value.exhibition)));
const rollMotionEnabled = computed(() => motionReady.value && displayedScene.value === 'roll');
</script>

<template>
  <section class="scene" :inert="displayedScene !== 'roll'" :aria-hidden="displayedScene !== 'roll'"
    :class="{ 'is-active': displayedScene === 'roll' }" data-scene-panel="roll" aria-label="Roll 与先手">
    <div class="scene-body roll-body">
      <div class="p-roll">
        <div class="p-roll-arena roll-sides">
          <article v-for="team in (['a', 'b'] as const)" :key="team"
            class="p-roll-panel" :class="[`p-roll-panel--${team}`, `is-${panelState(team)}`]"
            :data-team="team" :data-roll-state="panelState(team)">
            <div class="p-roll-panel-head">
              <div>
                <small>{{ team === 'a' ? 'RED TEAM' : 'BLUE TEAM' }}</small>
                <h3 :title="view.names[team]">{{ view.names[team] }}</h3>
              </div>
              <span v-if="rollDiff?.winner === team" class="p-roll-win-stamp" :data-team="team">
                HIGHER ROLL · +{{ rollDiff.diff }}
              </span>
            </div>

            <div class="p-roll-big-wrap">
              <strong class="p-roll-num"
                v-emphasize="{ value: view.roll?.[team], scope: motionScope, enabled: displayedScene === 'roll' }">
                {{ rollVal(team) ?? '—' }}
              </strong>
              <span class="p-roll-outof">/ 100</span>
            </div>

            <div class="p-roll-scale" aria-hidden="true">
              <div class="p-scale-track">
                <i class="p-scale-fill" :style="{ width: `${barPercent(team)}%` }"></i>
              </div>
              <div class="p-scale-ticks">
                <span>0</span><span>25</span><span>50</span><span>75</span><span>100</span>
              </div>
            </div>
          </article>
        </div>

        <div class="p-roll-decision" :class="{ 'is-pending': !hasOrder, 'is-locked': orderLocked }"
          :data-pick-team="pickTeam || 'none'" :data-ban-team="banTeam || 'none'">
          <span class="p-rd-sheen" aria-hidden="true"
            v-emphasize="{ value: orderLocked ? `${pickTeam}:${banTeam || 'ex'}` : null, scope: motionScope, enabled: rollMotionEnabled, when: orderLocked, kind: 'roll-sheen' }"></span>

          <div v-show="hasOrder" class="p-rd-grid">
            <div class="p-rd-side p-rd-side--a" :data-team="pickTeam || 'none'"
              v-emphasize="{ value: pickTeam, scope: motionScope, enabled: rollMotionEnabled, when: !!pickTeam, kind: 'roll-choice' }">
              <template v-if="pickTeam">
                <span class="p-rd-badge" :class="`p-rd-badge--${pickTeam}`" data-first-action="pick">FIRST PICK</span>
                <strong class="p-rd-team" :title="view.names[pickTeam]">{{ view.names[pickTeam] }}</strong>
              </template>
              <span v-else class="p-rd-empty">FIRST PICK · PENDING</span>
            </div>

            <span class="p-rd-mid" :class="{ 'is-locked': orderLocked }"
              v-emphasize="{ value: orderLocked, scope: motionScope, enabled: rollMotionEnabled, when: orderLocked, kind: 'roll-lock' }">
              {{ orderLocked ? 'BP ORDER LOCKED' : 'BP ORDER' }}
            </span>

            <div class="p-rd-side p-rd-side--b" :data-team="banTeam || 'none'"
              v-emphasize="{ value: banTeam, scope: motionScope, enabled: rollMotionEnabled, when: !!banTeam, kind: 'roll-choice-right' }">
              <template v-if="banTeam">
                <span class="p-rd-badge" :class="`p-rd-badge--${banTeam}`" data-first-action="ban">FIRST BAN</span>
                <strong class="p-rd-team" :title="view.names[banTeam]">{{ view.names[banTeam] }}</strong>
              </template>
              <span v-else class="p-rd-empty">{{ view.exhibition ? 'EXHIBITION · NO BAN' : 'FIRST BAN · PENDING' }}</span>
            </div>
          </div>

          <p v-show="!hasOrder" class="roll-order-pending">ORDER PENDING</p>
        </div>
      </div>
    </div>
    <RosterFooter />
  </section>
</template>
