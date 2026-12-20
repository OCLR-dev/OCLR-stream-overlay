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
import { displaySlotLabel } from '../poolDisplay';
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
  const returningToPool = prism.active.value && prism.direction.value === 'to-mappool';
  return { value, scope: motionScope.value, enabled: motionReady.value, visible: displayedScene.value === 'mappool' && !returningToPool, when, kind: 'confirm' as const };
};

const REGULAR_MODS = ['NM', 'HD', 'HR', 'DT', 'FM', 'CA'];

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

const gridTemplateColumns = computed(() => {
  const groups = regularGroups.value;
  if (!groups.length) return '1fr';
  const maxCount = Math.max(...groups.map(g => g.entries.length), 1);
  return groups.map(group => {
    const weight = group.entries.length >= 5 && maxCount >= 5 ? 1.12 : 1;
    return `minmax(0, ${weight}fr)`;
  }).join(' ');
});

const columnDensity = (count: number) => {
  if (count >= 8) return 'tight';
  if (count >= 6) return 'compact';
  return 'normal';
};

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
  <div class="p-mappool mappool-columns" data-mappool-columns :data-has-tb="tbEntries.length ? '1' : '0'">
    <p v-if="!regularGroups.length && !tbEntries.length" class="pool-empty">尚未加载本场图池 · 请在控制台设置</p>

    <div v-if="regularGroups.length" class="p-mp-view p-mp-view--index" :style="{ gridTemplateColumns }">
      <article v-for="group in regularGroups" :key="group.mod" class="p-idx-col mappool-column"
        :data-mod="group.mod" :data-dense="columnDensity(group.entries.length)"
        :aria-label="`${group.mod} 谱面列表`" :style="modColorStyle(group.mod)">
        <header class="p-idx-head map-group-head">
          <strong>{{ group.mod }}</strong>
        </header>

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
              'has-winner': !!entry.winnerTeam,
              'is-win-a': entry.winnerTeam === 'a',
              'is-win-b': entry.winnerTeam === 'b',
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
              <span v-if="entry.status === 'banned' || entry.winnerTeam || picked(entry)"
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

    <!-- Dedicated Centered Compact TB Focal Plaque (never stretched full-width) -->
    <div v-if="tbEntries.length" class="p-tb-row" data-mod="TB">
      <div class="p-tb-wing" aria-hidden="true"><span>TIEBREAKER</span></div>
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
          <div class="p-tb-art">
            <MapArtwork :key="artworkKey(entry)" :beatmap-id="entry.beatmapId" variant="cover" />
          </div>
          <div class="p-tb-copy">
            <small>FINAL DECIDER · 决胜图</small>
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
        </article>
      </div>
      <div class="p-tb-wing p-tb-wing--r" aria-hidden="true"><span>决胜图</span></div>
    </div>
  </div>
</template>
