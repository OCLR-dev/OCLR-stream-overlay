<script setup lang="ts">
import { computed } from 'vue';
import { vEmphasize } from '../motion';
import { useOverlay } from '../useOverlay';
import { modColorStyle } from '../modColors';
import { customWaitingPoolRule } from '../poolDisplay';
import RosterPlayerName from './RosterPlayerName.vue';
import TeamFlag from './TeamFlag.vue';
import TierBadge from './TierBadge.vue';
import {
  realRosterMembers,
  winnerHeadlineTier,
  type VictoryRecapItem,
} from '../victoryDisplay';
import type { RosterMember, Team } from '../model';

const { state, displayedScene, view, session, motionScope } = useOverlay();

const displayName = (player: RosterMember) =>
  player.name?.trim() || (player.osuId != null ? String(player.osuId) : '未知');
const avatarUrl = (player: RosterMember) =>
  player.osuId != null ? `https://a.ppy.sh/${player.osuId}` : 'https://a.ppy.sh/';
const initial = (player: RosterMember) =>
  [...displayName(player).replace(/\s+/g, '')].slice(0, 2).join('').toUpperCase() || '?';
const hideBroken = (event: Event) => {
  if (event.target instanceof HTMLImageElement) event.target.hidden = true;
};

const teamRoster = (team: Team) => realRosterMembers(view.value.fullRoster(team), view.value.hasRoster(team));
const winnerRoster = computed(() => (view.value.winnerTeam ? teamRoster(view.value.winnerTeam) : []));
const dualHasAnyRoster = computed(() => teamRoster('a').length > 0 || teamRoster('b').length > 0);

const squadCols = (count: number) => {
  if (count <= 4) return 1;
  if (count <= 10) return 2;
  return 3;
};

const winnerTeamData = computed(() => {
  const team = view.value.winnerTeam;
  return team && session.value ? session.value.match.teams[team] : null;
});

const loserName = computed(() => {
  if (!view.value.winnerTeam) return '';
  return view.value.winnerTeam === 'a' ? view.value.names.b : view.value.names.a;
});

const winnerTitleSize = computed(() => winnerHeadlineTier(view.value.winner || '全场胜者待确认'));

const recapTooltip = (item: VictoryRecapItem) => {
  const pickText = item.mod === 'TB' ? '决胜图 TB' : item.pickedBy ? `${view.value.names[item.pickedBy]} Pick` : 'Pick 未知';
  const winText = item.winner ? `${view.value.names[item.winner]} 胜` : '本图平局';
  const exText = item.exTeam ? ` · EX（${view.value.names[item.exTeam]}）` : '';
  const margin = item.marginText ? ` · 分差 ${item.marginText}` : '';
  const mapTitle = item.title ? ` · ${item.title}` : '';
  return `#${item.order} ${item.label}${mapTitle}｜${pickText} → ${winText}${exText}${margin}`;
};

const banSummary = (team: Team) => {
  const items = Array.from({ length: view.value.banCount }, (_, idx) => view.value.banText(team, idx))
    .filter(label => label && label !== '未确认');
  return items.length ? items.join(' / ') : '未记录';
};

const orderSummary = (team: Team) => {
  const tags: string[] = [];
  if (state.pickFirst === team) tags.push('1ST PICK');
  if (state.banFirst === team) tags.push('1ST BAN');
  return tags.length ? tags.join(' · ') : '';
};

const poolRule = computed(() => {
  if (view.value.exhibition) return view.value.seriesTarget;
  const current = session.value;
  if (current?.match.custom) return customWaitingPoolRule(current);
  return current || !view.value.shared ? '每队 2 Ban · 决胜图 TB' : '';
});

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
  return ordered.map(mod => ({ mod, count: (buckets.get(mod) || []).length }));
});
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
      <!-- Mode A: Confirmed Winner — 2-Column Editorial Championship Broadsheet -->
      <div v-if="view.winnerTeam" class="p-victory">
        <div class="p-vic-left">
          <div class="p-vic-frontpage" :data-team="view.winnerTeam" :data-championship="view.isChampionship ? '1' : '0'"
            v-emphasize="{ value: [view.winnerTeam, view.winner], scope: motionScope, enabled: displayedScene === 'victory', kind: 'winner' }">
            <div class="p-vf-top">
              <span class="p-vf-kicker" :data-team="view.winnerTeam">
                {{ view.isChampionship ? 'CHAMPION' : 'SERIES WINNER' }} // <span data-victory-stage>{{ view.meta.label }}</span>
                <template v-if="view.meta.format && !view.meta.label.includes(view.meta.format)"> · {{ view.meta.format }}</template>
              </span>
              <span v-if="!view.warmup" class="p-vf-score-stamp" data-victory-scoreboard>
                <b :class="{ 'is-win': view.winnerTeam === 'a' }">{{ view.series.a ?? '—' }}</b>
                <i>—</i>
                <b :class="{ 'is-win': view.winnerTeam === 'b' }">{{ view.series.b ?? '—' }}</b>
              </span>
            </div>

            <div class="p-vf-hero">
              <TeamFlag class="p-vic-flag" :data-team="view.winnerTeam" :team="winnerTeamData" :name="view.winner || ''" />
              <div class="p-vf-copy">
                <h3 class="p-vic-name" :data-size="winnerTitleSize" :title="view.winner || ''">{{ view.winner }}</h3>
                <div class="p-vic-sub">
                  DEFEATED {{ loserName }} · {{ view.seriesTarget }}
                </div>
              </div>
            </div>
          </div>

          <section class="p-vic-squad" :data-team="view.winnerTeam" data-victory-roster
            :aria-label="`${view.winner} 获胜阵容`">
            <header class="p-rs-head">
              <b>{{ view.isChampionship ? 'CHAMPION SQUAD // 冠军阵容' : 'WINNING SQUAD // 获胜阵容' }}</b>
              <span>{{ winnerRoster.length ? `${winnerRoster.length} PLAYERS` : 'ROSTER NOT LISTED' }}</span>
            </header>
            <div v-if="winnerRoster.length" class="p-vic-squad-grid"
              :data-cols="squadCols(winnerRoster.length)" :data-count="winnerRoster.length">
              <article v-for="(player, idx) in winnerRoster" :key="player.id"
                class="p-rs-row" :class="{ 'is-present': player.present, 'in-room-a': view.winnerTeam === 'a' && player.present, 'in-room-b': view.winnerTeam === 'b' && player.present }"
                :data-present="!!player.present" :data-team="view.winnerTeam" :data-slot="player.slot">
                <span class="p-rs-idx">{{ String(idx + 1).padStart(2, '0') }}</span>
                <div class="p-rs-ava">
                  <span class="p-rs-ava-fallback" aria-hidden="true">{{ initial(player) }}</span>
                  <img v-if="player.osuId != null" :src="avatarUrl(player)" :alt="`${displayName(player)} 的 osu! 头像`" @error="hideBroken">
                </div>
                <div class="p-rs-copy">
                  <RosterPlayerName class="p-rs-name" :text="displayName(player)" />
                  <div class="p-rs-uid">{{ player.osuId != null ? `UID ${player.osuId}` : 'UID —' }}</div>
                </div>
                <div class="p-rs-status">
                  <TierBadge :tier="player.tier" />
                </div>
              </article>
            </div>
            <div v-else class="p-vic-empty-squad">本场未录入该队成员名单</div>
          </section>
        </div>

        <!-- Right Column (43%): Full SERIES SCORECARD Map-by-Map Ledger -->
        <aside class="p-vic-ledger" data-victory-recap aria-label="本场逐图战报台账">
          <header class="p-vl-head">
            <strong>SERIES SCORECARD</strong>
            <span>{{ view.recapRounds.length ? `${view.recapRounds.length} MAPS PLAYED` : 'NO MAP RECORDS' }}</span>
          </header>

          <div v-if="view.recapRounds.length" class="p-vl-rows" :data-dense="view.recapRounds.length >= 11 ? '1' : '0'">
            <div v-for="item in view.recapRounds" :key="item.id" class="p-vl-row"
              :class="{ 'win-a': item.winner === 'a', 'win-b': item.winner === 'b', 'win-draw': !item.winner }"
              :title="recapTooltip(item)">
              <span class="p-vl-ord">#{{ String(item.order).padStart(2, '0') }}</span>
              <span class="p-vl-slot" :style="modColorStyle(item.mod)">{{ item.label }}</span>
              <span class="p-vl-map" :title="item.title || item.label">
                {{ item.title || item.label }}
                <em v-if="item.exTeam" class="p-vl-ex" :data-team="item.exTeam">EX</em>
              </span>
              <span class="p-vl-win" :class="item.winner || 'draw'">
                {{ item.winner === 'a' ? '红队胜' : item.winner === 'b' ? '蓝队胜' : '平局' }}
              </span>
              <span class="p-vl-margin">{{ item.marginText || '—' }}</span>
            </div>
          </div>

          <div v-else class="p-vl-summary">
            <div class="p-pause-row"><span>比赛阶段</span><strong>{{ view.meta.label }}</strong></div>
            <div class="p-pause-row"><span>赛制规格</span><strong>{{ state.mode }} · {{ view.seriesTarget }}</strong></div>
            <div class="p-pause-row"><span>红队先手与禁用</span><strong>{{ [orderSummary('a'), view.exhibition ? '' : `禁 ${banSummary('a')}`].filter(Boolean).join(' · ') || '未记录' }}</strong></div>
            <div class="p-pause-row"><span>蓝队先手与禁用</span><strong>{{ [orderSummary('b'), view.exhibition ? '' : `禁 ${banSummary('b')}`].filter(Boolean).join(' · ') || '未记录' }}</strong></div>
            <div v-if="view.hasSeriesAdjustment" class="p-pl-note">本场比分由导播直接校正，无逐图自动战报记录。</div>
          </div>
        </aside>
      </div>

      <!-- Mode B: Pending Confirmation or Exhibition Draw — Symmetrical Dual Broadsheet -->
      <div v-else class="p-victory-dual">
        <div class="p-vic-dual-hero">
          <div class="p-vdh-side p-vdh-side--a">
            <span class="p-wait-kicker p-wait-kicker--a">RED TEAM</span>
            <strong :title="view.names.a">{{ view.names.a }}</strong>
          </div>
          <div class="p-vdh-center" data-victory-scoreboard>
            <small>{{ view.drawnExhibition ? 'EXHIBITION DRAW · 表演赛平局' : 'RESULT PENDING · 全场胜者待确认' }}</small>
            <div class="p-vdh-score">
              <b>{{ view.series.a ?? '—' }}</b>
              <span>—</span>
              <b>{{ view.series.b ?? '—' }}</b>
            </div>
            <span class="p-vdh-meta" data-victory-stage>{{ view.meta.label }} · {{ view.seriesTarget }}</span>
          </div>
          <div class="p-vdh-side p-vdh-side--b">
            <span class="p-wait-kicker p-wait-kicker--b">BLUE TEAM</span>
            <strong :title="view.names.b">{{ view.names.b }}</strong>
          </div>
        </div>

        <div v-if="dualHasAnyRoster" class="p-wait-rosters" data-victory-dual-rosters>
          <section v-for="team in (['a', 'b'] as const)" :key="team" class="p-roster-sheet" :data-team="team">
            <header class="p-rs-head">
              <b>{{ team === 'a' ? 'RED SQUAD // ROSTER' : 'BLUE SQUAD // ROSTER' }}</b>
              <span>{{ teamRoster(team).length ? `${teamRoster(team).length} PLAYERS` : 'NO ROSTER' }}</span>
            </header>
            <div v-if="teamRoster(team).length" class="p-rs-grid" :data-cols="squadCols(teamRoster(team).length)">
              <article v-for="(player, idx) in teamRoster(team)" :key="player.id" class="p-rs-row"
                :class="{ 'is-present': player.present, 'in-room-a': team === 'a' && player.present, 'in-room-b': team === 'b' && player.present }"
                :data-present="!!player.present">
                <span class="p-rs-idx">{{ String(idx + 1).padStart(2, '0') }}</span>
                <div class="p-rs-ava">
                  <span class="p-rs-ava-fallback" aria-hidden="true">{{ initial(player) }}</span>
                  <img v-if="player.osuId != null" :src="avatarUrl(player)" :alt="`${displayName(player)} 的 osu! 头像`" @error="hideBroken">
                </div>
                <div class="p-rs-copy">
                  <RosterPlayerName class="p-rs-name" :text="displayName(player)" />
                  <div class="p-rs-uid">{{ player.osuId != null ? `UID ${player.osuId}` : 'UID —' }}</div>
                </div>
                <div class="p-rs-status"><TierBadge :tier="player.tier" /></div>
              </article>
            </div>
            <div v-else class="p-vic-empty-squad">本场未录入该队选手名单</div>
          </section>
        </div>

        <div v-if="view.recapRounds.length" class="p-vic-dual-recap" data-victory-recap>
          <span class="p-vdr-label">SCORECARD · {{ view.recapRounds.length }} MAPS</span>
          <div class="p-vdr-chips">
            <span v-for="item in view.recapRounds" :key="item.id" class="p-vdr-chip" :data-winner="item.winner || 'draw'" :title="recapTooltip(item)">
              <b :style="modColorStyle(item.mod)">{{ item.label }}</b>
              <i>{{ item.winner === 'a' ? '红胜' : item.winner === 'b' ? '蓝胜' : '平' }}</i>
            </span>
          </div>
        </div>
      </div>
    </div>

    <footer class="scene-footer victory-footer" aria-label="本场图池与规则概览">
      <div class="waiting-pool-card p-pool-foot">
        <div class="waiting-pool-head">
          <strong class="waiting-pool-name">{{ view.poolName }} · {{ view.pool.length ? `共 ${view.pool.length} 张谱面` : view.seriesTarget }}</strong>
          <div class="waiting-pool-badges">
            <span v-if="!view.exhibition && banSummary('a') !== '未记录'" class="waiting-pool-badge is-a">红禁 {{ banSummary('a') }}</span>
            <span v-if="!view.exhibition && banSummary('b') !== '未记录'" class="waiting-pool-badge is-b">蓝禁 {{ banSummary('b') }}</span>
            <span v-else-if="poolRule" class="waiting-pool-badge">{{ poolRule }}</span>
          </div>
        </div>
        <div v-if="poolGroups.length" class="waiting-pool-mods p-pool-mods" :style="{ '--pool-mod-count': poolGroups.length }">
          <div v-for="group in poolGroups" :key="group.mod" class="waiting-mod-group p-pool-mod" :data-mod="group.mod" :style="modColorStyle(group.mod)">
            <b>{{ group.mod }}</b>
            <span>{{ group.count }} 张</span>
          </div>
        </div>
        <div v-else class="waiting-pool-empty"><p>{{ view.meta.label }} · {{ view.seriesTarget }}</p></div>
      </div>
    </footer>
  </section>
</template>
