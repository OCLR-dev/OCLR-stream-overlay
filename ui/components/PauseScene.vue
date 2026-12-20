<script setup lang="ts">
import { computed } from 'vue';
import { useOverlay } from '../useOverlay';
import { displaySlotLabel } from '../poolDisplay';
import MapInfo from './MapInfo.vue';

const { state, displayedScene, view } = useOverlay();

const monolithTone = computed(() => {
  if (view.value.pauseTeam === 'a') return 'a';
  if (view.value.pauseTeam === 'b') return 'b';
  return 'accent';
});

const pauseKicker = computed(() => {
  if (state.pauseType === 'tactical') {
    if (view.value.pauseTeam === 'a') return 'TACTICAL TIMEOUT · RED TEAM';
    if (view.value.pauseTeam === 'b') return 'TACTICAL TIMEOUT · BLUE TEAM';
    return 'TACTICAL TIMEOUT';
  }
  if (state.pauseType === 'technical') return 'TECHNICAL INTERMISSION';
  return 'MATCH INTERMISSION';
});

const roundMeta = computed(() => {
  const pad = String(view.value.roundNumber).padStart(2, '0');
  const slot = view.value.shared ? displaySlotLabel(view.value.currentMap, view.value.pool) : view.value.mod;
  return slot && slot !== '—' ? `ROUND ${pad} · ${slot}` : `ROUND ${pad}`;
});

const pauseSubtitle = computed(() => {
  if (state.pauseType === 'tactical') return '比赛进度已保留，双方选手调整结束后由裁判恢复开局。';
  if (state.pauseType === 'technical') return '正在排查技术或房间问题，当前比分与图池状态已安全锁定。';
  return '比赛暂时中止，当前进度已保留，恢复后将直接回到原画面。';
});
</script>

<template>
  <section class="scene" :class="{ 'is-active': displayedScene === 'pause' }" :inert="displayedScene !== 'pause'"
    :aria-hidden="displayedScene !== 'pause'" data-scene-panel="pause" aria-labelledby="pause-title">
    <div class="scene-body pause-body">
      <div class="p-pause pause-layout">
        <!-- Left 60%: Inverted Charcoal Intermission Monolith -->
        <section class="p-pause-monolith pause-primary" :data-tone="monolithTone">
          <div class="p-pm-top">
            <span class="p-pm-tag">
              <span class="p-pm-bars" aria-hidden="true"><i></i><i></i></span>
              {{ pauseKicker }}
            </span>
            <span class="p-pm-round">{{ roundMeta }}</span>
          </div>

          <div class="p-pm-clock-block">
            <small>{{ view.pauseClock ? 'REMAINING TIME // 暂停剩余倒计时' : 'INTERMISSION // 比赛暂停中' }}</small>
            <div v-if="view.pauseClock" class="p-pm-clock pause-countdown" :class="{ 'is-ended': view.pauseTimerEnded }" data-pause-countdown>
              <strong :class="{ 'is-soon': view.pauseTimerEnded }">{{ view.pauseTimerEnded ? '即将开始…' : view.pauseClock }}</strong>
            </div>
            <div v-else class="p-pm-clock p-pm-clock--static">PAUSED</div>
            <div class="p-pm-progress" aria-hidden="true">
              <i :style="{ width: view.pauseClock ? `${Math.round(view.pauseProgress * 100)}%` : '100%' }"></i>
            </div>
          </div>

          <div class="p-pm-foot">
            <h2 id="pause-title" data-pause-title>
              <span data-pause-headline>{{ view.pauseTitle }}</span>
            </h2>
            <p>{{ pauseSubtitle }}</p>
          </div>
        </section>

        <!-- Right 40%: White Pause Quota Ledger -->
        <section class="p-pause-ledger pause-side">
          <div class="p-pl-title">
            <strong>PAUSE LEDGER</strong>
            <span>MATCH TIMEOUT STATUS</span>
          </div>

          <div class="p-pl-rows">
            <div class="p-pause-row">
              <span>暂停类型</span>
              <strong data-pause-type-label>{{ view.pauseTypeLabel }}</strong>
            </div>
            <div v-if="view.pauseTeamName" class="p-pause-row pause-row--team" :data-team="view.pauseTeam" data-pause-team>
              <span>发起队伍</span>
              <strong data-pause-team-label>{{ view.pauseTeamName }}</strong>
            </div>
            <div class="p-pause-row pause-row--a">
              <span>{{ view.shared ? `${view.names.a} 战术暂停` : '红队战术暂停额度' }}</span>
              <span class="p-quota-dots">
                <i class="p-qdot" :class="view.pauseTeam === 'a' ? 'used-a' : 'idle'" aria-hidden="true"></i>
                <strong data-pause-a-status>{{ view.pauseA }}</strong>
              </span>
            </div>
            <div class="p-pause-row pause-row--b">
              <span>{{ view.shared ? `${view.names.b} 战术暂停` : '蓝队战术暂停额度' }}</span>
              <span class="p-quota-dots">
                <i class="p-qdot" :class="view.pauseTeam === 'b' ? 'used-b' : 'idle'" aria-hidden="true"></i>
                <strong data-pause-b-status>{{ view.pauseB }}</strong>
              </span>
            </div>
            <div v-if="!view.shared" class="p-pause-row">
              <span>断线重赛机会</span>
              <strong data-rematch-status>{{ view.rematch }}</strong>
            </div>
          </div>

          <div class="p-pl-note">
            当前待打谱面与双方系列比分已锁定，恢复后将直接返回原播出画面。
          </div>
        </section>
      </div>
    </div>

    <footer class="scene-footer playing-footer pause-footer">
      <MapInfo />
    </footer>
  </section>
</template>
