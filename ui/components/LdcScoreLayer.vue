<script setup lang="ts">
import { computed } from 'vue';
import { captureSlotRects } from '../../src/playing-layout.js';
import type { CompetitionScore, LdcPlayerScore, LdcS2Mask, LdcS2MaskAlign } from '../session';

const props = defineProps<{
  active: boolean;
  scale: number;
  source: '4x3' | '16x9';
  ipcState: number | null;
  calculation: CompetitionScore | null;
  mask: LdcS2Mask;
}>();

const fmtComma = (value: number | null | undefined) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return Math.trunc(value).toLocaleString('en-US');
};

const isRanking = computed(() => props.ipcState === 4);

const align = computed<LdcS2MaskAlign>(() =>
  props.mask.align === 'top-right' ? 'top-right' : 'top-center',
);

const pendingLabel = (player: LdcPlayerScore): string => {
  if (player.scoreStatus === 'unbound') return '未绑定';
  if (player.scoreStatus === 'duplicate-uid') return '重复 UID';
  if (player.scoreStatus === 'missing-score') return '待同步';
  return '待核对';
};

const zoneBadge = (player: LdcPlayerScore): { text: string; tone: string } | null => {
  if (player.zone === 'capped') return { text: '封顶', tone: 'cap' };
  if (player.zone === 'dual-soft') return { text: '双软线', tone: 'dual' };
  if (player.zone === 'personal-soft') return { text: '个人线', tone: 'soft' };
  if (player.zone === 'tier-soft') return { text: 'Tier线', tone: 'tier' };
  return null;
};

const cells = computed(() => {
  if (!props.active || !props.calculation || props.calculation.rule !== 'ldc-s2-v3.1') return [];
  const rects = captureSlotRects(props.source, 4);
  const players = props.calculation.players || [];
  const byIpc = new Map<number, LdcPlayerScore>();
  for (const player of players) {
    if (typeof player.ipcId === 'number' && player.ipcId >= 0 && player.ipcId < rects.length) {
      byIpc.set(player.ipcId, player);
    }
  }
  const currentAlign = align.value;
  return rects.map(rect => {
    const player = byIpc.get(rect.ipcId) || null;
    if (!player) return null;
    const hasContribution = typeof player.score === 'number' && Number.isFinite(player.score);
    const badge = hasContribution ? zoneBadge(player) : null;
    const heightScale = rect.h < 360 ? rect.h / 360 : 1;
    const compact = rect.h < 320;
    const maskWidth = props.mask.width;
    const maskHeight = Math.max(30, Math.round(props.mask.height * heightScale));
    const offsetX = props.mask.offsetX;
    const offsetY = Math.round(props.mask.offsetY * heightScale);
    const left = currentAlign === 'top-right'
      ? rect.w - maskWidth + offsetX
      : Math.round((rect.w - maskWidth) / 2) + offsetX;
    const mainText = hasContribution ? fmtComma(player.score) : pendingLabel(player);
    return {
      rect,
      player,
      compact,
      hasContribution,
      mainText,
      rawText: fmtComma(player.rawScore),
      badge,
      maskStyle: {
        width: `${maskWidth}px`,
        height: `${maskHeight}px`,
        left: `${left}px`,
        top: `${offsetY}px`,
      },
    };
  }).filter((item): item is NonNullable<typeof item> => item !== null);
});
</script>

<template>
  <div
    v-if="active && cells.length > 0"
    class="ldc-score-layer"
    :class="{ 'is-ranking': isRanking, 'is-source-16x9': source === '16x9' }"
    data-ldc-score-layer
    :data-align="align"
    :data-source="source"
    :data-estimated="calculation?.estimated ? '1' : '0'"
    :style="{ transform: `scale(${scale})` }"
    aria-label="LDC S2 V3.1 个人贡献分数层"
  >
    <div
      v-for="item in cells"
      :key="`${item.rect.ipcId}-${item.player.osuId}`"
      class="ldc-cell-anchor"
      :data-ipc-id="item.rect.ipcId"
      :data-team="item.rect.team"
      :data-osu-id="item.player.osuId"
      :style="{
        left: `${item.rect.x}px`,
        top: `${item.rect.y}px`,
        width: `${item.rect.w}px`,
        height: `${item.rect.h}px`,
      }"
    >
      <div
        class="ldc-score-mask"
        :class="[
          `ldc-score-mask--${item.rect.team}`,
          `ldc-score-mask--${align}`,
          {
            'is-compact': item.compact,
            'is-pending': !item.hasContribution,
            'is-danger': item.player.scoreStatus === 'duplicate-uid',
            'is-capped': item.hasContribution && item.player.zone === 'capped',
          },
        ]"
        :data-zone="item.player.zone || 'none'"
        :data-status="item.player.scoreStatus || 'unknown'"
        :data-align="align"
        :style="item.maskStyle"
      >
        <div class="ldc-mask-plate" aria-hidden="true"></div>
        <div class="ldc-mask-accent" aria-hidden="true"></div>
        <div class="ldc-mask-content">
          <div class="ldc-mask-main">
            <strong class="ldc-contrib-value">{{ item.mainText }}</strong>
          </div>
          <div class="ldc-mask-sub">
            <span v-if="item.player.tier" class="ldc-tier-mini" :data-tier="item.player.tier">T{{ item.player.tier }}</span>
            <span class="ldc-raw-label">原分</span>
            <span class="ldc-raw-value">{{ item.rawText }}</span>
          </div>
        </div>
        <span
          v-if="item.badge"
          class="ldc-zone-flag"
          :data-tone="item.badge.tone"
        >{{ item.badge.text }}</span>
      </div>
    </div>
  </div>
</template>
