<script setup lang="ts">
import { vEmphasize } from '../motion';
import { useOverlay } from '../useOverlay';
import RosterFooter from './RosterFooter.vue';
const { state, displayedScene, view, motionScope } = useOverlay();
</script>
<template>
  <section class="scene" :inert="displayedScene !== 'roll'" :aria-hidden="displayedScene !== 'roll'" :class="{ 'is-active': displayedScene === 'roll' }" data-scene-panel="roll" aria-label="Roll 与先手">
    <div class="scene-body roll-body">
      <span class="scene-eyebrow">投点 / 确定先后手</span><h2>投点结果</h2>
      <div class="roll-sides">
        <div v-for="team in (['a', 'b'] as const)" :key="team" :data-team="team">
          <h3 :title="view.names[team]">{{ view.names[team] }}</h3>
          <strong v-emphasize="{ value: view.roll?.[team], scope: motionScope, enabled: displayedScene === 'roll' }">{{ view.roll?.[team] ?? '—' }}</strong>
          <div class="roll-first-actions" v-emphasize="{ value: [state.pickFirst === team, state.banFirst === team], scope: motionScope, enabled: displayedScene === 'roll' }">
            <span v-show="state.pickFirst === team" class="footer-kicker" data-first-action="pick">先选择</span>
            <span v-show="state.banFirst === team" class="footer-kicker" data-first-action="ban">先禁用</span>
          </div>
        </div>
      </div>
      <p v-if="state.pickFirst === 'unknown' && state.banFirst === 'unknown'" class="roll-order-pending">先手待确认</p>
    </div>
    <RosterFooter />
  </section>
</template>
