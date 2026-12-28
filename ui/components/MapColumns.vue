<script setup lang="ts">
import { computed, watch } from 'vue';
import { vEmphasize } from '../motion';
import { resolveMapConfirmEmphasis, type MapConfirmMark } from '../prismTransition';
import { useOverlay } from '../useOverlay';
import { modColorStyle } from '../modColors';
import MapArtwork from './MapArtwork.vue';
import { poolMetadata } from '../mapMetadata';
import { mapStarDisplay } from '../mapStats';
import { mapParameterDisplay, testModForCategory } from '../mapParameters';
import { displaySlotLabel, packPoolColumns } from '../poolDisplay';
import type { PoolEntry } from '../session';

const { view, displayedScene, prism, motionScope, motionReady } = useOverlay();
const settledMarks = new Map<string, MapConfirmMark>();
const syncSettledMarks = () => {
  settledMarks.clear();
  for (const entry of view.value.pool) settledMarks.set(entry.id, [entry.status, entry.actionTeam]);
};
watch(motionScope, syncSettledMarks, { immediate: true, flush: 'sync' });
watch([() => view.value.pool, () => prism.active.value], ([, active]) => {
  if (!active) syncSettledMarks();
}, { immediate: true, flush: 'post' });

const confirmBinding = (entry: { id: string; status: string; actionTeam: 'a' | 'b' | null }) => {
  const { value, when } = resolveMapConfirmEmphasis(
    [entry.status, entry.actionTeam],
    settledMarks.get(entry.id),
    prism.active.value,
  );
  const returningToPool = prism.active.value && (prism.direction.value === 'to-mappool' || prism.direction.value === 'roll-to-mappool');
  return { value, scope: motionScope.value, enabled: motionReady.value, visible: displayedScene.value === 'mappool' && !returningToPool, when, kind: 'confirm' as const };
};

const REGULAR_MODS = ['NM', 'HD', 'HR', 'DT', 'EZ', 'HT', 'FL', 'FM', 'CA'];

const regularGroups = computed(() => {
  const pool = view.value.pool;
  const knownMods = REGULAR_MODS.filter(mod => pool.some(entry => entry.mod === mod));
  const extraMods = [...new Set(pool.map(entry => entry.mod))].filter(mod => mod !== 'TB' && !REGULAR_MODS.includes(mod));
  return [...knownMods, ...extraMods].map(mod => {
    const entries = pool.filter(entry => entry.mod === mod);
    return { mod, entries };
  });
});

const tbEntries = computed(() => view.value.pool.filter(entry => entry.mod === 'TB'));

const hasActivePick = computed(() => view.value.pool.some(entry => entry.current));

const packedColumns = computed(() => packPoolColumns(regularGroups.value));

const maxColumnCount = computed(() => Math.max(...packedColumns.value.map(c => c.count), 1));

const gapSpecFor = (groupCount: number, totalCards: number) => {
  const dense = maxColumnCount.value >= 7;
  const cardGap = groupCount > 1 ? (dense ? 5 : 6) : (dense ? 6 : 8);
  const groupGap = groupCount > 1 ? (dense ? 12 : 16) : cardGap;
  const totalGap = Math.max(0, totalCards - groupCount) * cardGap + Math.max(0, groupCount - 1) * groupGap;
  return { cardGap, groupGap, totalGap };
};

const maxTotalGap = computed(() =>
  Math.max(...packedColumns.value.map(c => gapSpecFor(c.groups.length, c.count).totalGap), 0),
);

const gridStyle = computed(() => ({
  gridTemplateColumns: packedColumns.value.length ? `repeat(${packedColumns.value.length}, minmax(0, 1fr))` : '1fr',
  '--pool-max-rows': String(maxColumnCount.value),
  '--pool-max-gap': `${maxTotalGap.value}px`,
}));

const columnStyle = (groupCount: number, totalCards: number) => {
  const { cardGap, groupGap } = gapSpecFor(groupCount, totalCards);
  return {
    '--pool-card-gap': `${cardGap}px`,
    '--pool-group-gap': `${groupGap}px`,
  };
};

const poolDensity = computed(() => {
  const count = maxColumnCount.value;
  if (count >= 9) return 'tight';
  if (count >= 7) return 'compact';
  return 'normal';
});

const trimmed = (value: string | null | undefined) => typeof value === 'string' ? value.trim() : '';
const artistFor = (entry: PoolEntry) => trimmed(entry.artist) || trimmed(poolMetadata(entry)?.artist);
const artworkKey = (entry: PoolEntry) => entry.setId ?? poolMetadata(entry)?.setId ?? undefined;
const difficultyFor = (entry: PoolEntry) => trimmed(entry.difficulty) || trimmed(poolMetadata(entry)?.difficulty);
const subText = (entry: PoolEntry) => {
  const parts = [artistFor(entry), difficultyFor(entry)].filter(Boolean);
  return parts.join(' · ') || '—';
};
const starFor = (entry: PoolEntry) => mapStarDisplay(poolMetadata(entry), testModForCategory(entry.mod));

const tbParams = (entry: PoolEntry) => {
  const meta = poolMetadata(entry);
  const display = mapParameterDisplay(entry.beatmapId, 'official', null, meta, entry.mod);
  const byLabel = new Map(display.rows.map(row => [row.label, row.value]));
  const cs = byLabel.get('CS');
  const ar = byLabel.get('AR');
  const bpm = byLabel.get('BPM');
  const time = byLabel.get('TIME');
  const top = [cs && cs !== '—' ? `CS ${cs}` : '', ar && ar !== '—' ? `AR ${ar}` : ''].filter(Boolean).join(' · ');
  const bottom = [bpm && bpm !== '—' ? `BPM ${bpm}` : '', time && time !== '—' ? time : ''].filter(Boolean).join(' · ');
  return { top, bottom };
};

type PoolCardState = Pick<PoolEntry, 'mod'> & { status: string; actionTeam: 'a' | 'b' | null; winnerTeam: 'a' | 'b' | null; current: boolean };
const picked = (entry: PoolCardState) => entry.mod !== 'TB' && !entry.winnerTeam && (entry.status === 'picked' || entry.status === 'used');
const chosen = (entry: PoolCardState) => picked(entry) && entry.current;
const hasPickAndWin = (entry: PoolCardState) => entry.mod !== 'TB' && !!entry.winnerTeam && !!entry.actionTeam;

const stateText = (entry: PoolCardState) => {
  if (entry.winnerTeam) return 'WIN';
  if (entry.mod === 'TB') return entry.status !== 'open' ? 'LIVE' : 'TB';
  return entry.status === 'banned' ? 'BAN' : 'PICK';
};

const tagClass = (entry: PoolCardState) => {
  if (entry.winnerTeam === 'a') return 'win-a';
  if (entry.winnerTeam === 'b') return 'win-b';
  if (entry.mod === 'TB') return 'tb';
  if (entry.status === 'banned') return entry.actionTeam === 'b' ? 'ban-b' : 'ban-a';
  if (picked(entry)) return entry.actionTeam === 'b' ? 'pick-b' : 'pick-a';
  return '';
};
</script>

<template>
  <div class="p-mappool mappool-columns" data-mappool-columns :data-has-tb="tbEntries.length ? '1' : '0'" :data-has-active-pick="hasActivePick ? '1' : '0'">
    <p v-if="!regularGroups.length && !tbEntries.length" class="pool-empty">尚未加载本场图池 · 请在控制台设置</p>

    <div v-if="packedColumns.length" class="p-mp-view p-mp-view--index" :style="gridStyle" :data-cols="packedColumns.length" :data-dense="poolDensity">
      <div v-for="(column, colIdx) in packedColumns" :key="colIdx" class="p-bento-col"
        :style="columnStyle(column.groups.length, column.count)">
        <article v-for="group in column.groups" :key="group.mod" class="p-idx-col mappool-column"
          :data-mod="group.mod" :data-dense="poolDensity"
          :aria-label="`${group.mod} 谱面列表`" :style="modColorStyle(group.mod)">
          <ol class="p-idx-list map-list">
            <li v-for="entry in group.entries" :key="entry.id" class="p-idx-item map-entry"
              :class="{
                'is-banned': entry.status === 'banned',
                'is-ban-a': entry.status === 'banned' && entry.actionTeam === 'a',
                'is-ban-b': entry.status === 'banned' && entry.actionTeam === 'b',
                'is-picked': picked(entry),
                'is-pick': chosen(entry),
                'is-pick-a': picked(entry) && entry.actionTeam === 'a',
                'is-pick-b': picked(entry) && entry.actionTeam === 'b',
                'is-pick-owner-a': entry.mod !== 'TB' && entry.status !== 'banned' && entry.actionTeam === 'a',
                'is-pick-owner-b': entry.mod !== 'TB' && entry.status !== 'banned' && entry.actionTeam === 'b',
                'has-winner': !!entry.winnerTeam,
                'is-win-a': entry.winnerTeam === 'a',
                'is-win-b': entry.winnerTeam === 'b',
                'is-steal': hasPickAndWin(entry) && entry.winnerTeam !== entry.actionTeam,
              }"
              :data-has-state="entry.status === 'banned' || !!entry.winnerTeam || picked(entry) ? 'true' : undefined"
              :data-winner="entry.winnerTeam || undefined"
              :data-map-index="entry.id"
              :data-map-state="entry.status"
              :data-team="entry.actionTeam"
              :data-mod="group.mod">
              <div class="p-idx-bg" aria-hidden="true">
                <MapArtwork :key="artworkKey(entry)" :beatmap-id="entry.beatmapId" variant="cover" />
              </div>

              <span class="map-confirmation"
                :class="entry.status === 'banned' ? 'map-confirmation--ban' : 'map-confirmation--pick'"
                aria-hidden="true" v-emphasize="confirmBinding(entry)">
                <span class="mc-frame">
                  <span class="mc-slot">{{ entry.label }}</span>
                  <b class="mc-kicker">{{ entry.status === 'banned' ? 'BANNED' : 'PICKED' }}</b>
                  <span class="mc-team">{{ entry.actionTeam ? view.names[entry.actionTeam] : 'CONFIRMED' }}</span>
                </span>
              </span>

              <div class="p-idx-num" :title="entry.label">
                <span>{{ entry.label }}</span>
              </div>

              <div class="p-idx-copy">
                <b :title="entry.title || '标题未知'">{{ entry.title || '标题未知' }}</b>
                <small :title="subText(entry)">{{ subText(entry) }}</small>
              </div>

              <div class="p-idx-right">
                <span v-if="hasPickAndWin(entry)"
                  class="p-mp-tag-pair map-status"
                  :data-pick-team="entry.actionTeam"
                  :data-winner="entry.winnerTeam"
                  :data-steal="entry.winnerTeam !== entry.actionTeam ? '1' : '0'"
                  :title="entry.statusLabel" :aria-label="entry.statusLabel">
                  <span class="p-mp-tag-seg p-mp-tag-seg--pick" :class="entry.actionTeam === 'b' ? 'pick-b' : 'pick-a'">PICK</span>
                  <span class="p-mp-tag-seg p-mp-tag-seg--win" :class="entry.winnerTeam === 'b' ? 'win-b' : 'win-a'">WIN</span>
                </span>
                <span v-else-if="entry.status === 'banned' || entry.winnerTeam || picked(entry)"
                  class="p-mp-tag map-status" :class="tagClass(entry)"
                  :data-winner="entry.winnerTeam" :title="entry.statusLabel" :aria-label="entry.statusLabel">
                  {{ stateText(entry) }}
                </span>
                <small v-if="entry.beatmapId > 0 && starFor(entry).value !== '—'" class="p-idx-star"
                  :title="`星数 ${starFor(entry).value}`" :aria-label="`星数 ${starFor(entry).value}`">
                  ★ {{ starFor(entry).value }}
                </small>
              </div>
            </li>
          </ol>
        </article>
      </div>
    </div>

    <!-- Dedicated Centered Compact TB Focal Plaque (never stretched full-width) -->
    <div v-if="tbEntries.length" class="p-tb-row" data-mod="TB">
      <div class="p-tb-stack">
        <article v-for="entry in tbEntries" :key="entry.id" class="p-tb-card map-entry"
          :class="{
            'is-pick': entry.current,
            'has-winner': !!entry.winnerTeam,
            'is-win-a': entry.winnerTeam === 'a',
            'is-win-b': entry.winnerTeam === 'b',
          }"
          :data-map-index="entry.id" :data-map-state="entry.status" :data-winner="entry.winnerTeam || undefined" data-mod="TB">
          <div class="p-tb-slot">
            <b>{{ displaySlotLabel(entry, view.pool) }}</b>
            <span v-if="entry.beatmapId > 0 && starFor(entry).value !== '—'">★ {{ starFor(entry).value }}</span>
          </div>
          <div class="p-tb-stage">
            <div class="p-tb-bg" aria-hidden="true">
              <MapArtwork :key="artworkKey(entry)" :beatmap-id="entry.beatmapId" variant="cover" />
            </div>
            <span class="map-confirmation map-confirmation--pick map-confirmation--tb"
              aria-hidden="true" v-emphasize="confirmBinding(entry)">
              <span class="mc-frame">
                <span class="mc-slot">{{ displaySlotLabel(entry, view.pool) }}</span>
                <b class="mc-kicker">TIEBREAKER</b>
              </span>
            </span>
            <div class="p-tb-copy">
              <strong :title="entry.title || '决胜图谱面'">{{ entry.title || '标题未知' }}</strong>
              <span :title="subText(entry)">{{ subText(entry) }}</span>
            </div>
            <div v-if="entry.winnerTeam || entry.status !== 'open' || tbParams(entry).top || tbParams(entry).bottom" class="p-tb-badge-col">
              <span v-if="entry.winnerTeam || entry.status !== 'open'" class="p-mp-tag map-status" :class="tagClass(entry)">
                {{ stateText(entry) }}
              </span>
              <template v-else>
                <b v-if="tbParams(entry).top">{{ tbParams(entry).top }}</b>
                <span v-if="tbParams(entry).bottom">{{ tbParams(entry).bottom }}</span>
              </template>
            </div>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>
