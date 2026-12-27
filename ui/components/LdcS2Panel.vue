<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import ControlSelect from './ControlSelect.vue';
import type {
  LdcS2Binding,
  LdcS2Config,
  LdcS2Dataset,
  LdcS2Mask,
  LdcS2MaskAlign,
  LdcS2RoundId,
  MatchTeam,
  RoomPlayer,
} from '../session';

const props = defineProps<{
  config: LdcS2Config | undefined;
  teams: Record<'a' | 'b', MatchTeam>;
  observedPlayers: RoomPlayer[];
  disabled: boolean;
}>();

const emit = defineEmits<{
  (e: 'update', payload: Record<string, unknown>): void;
}>();

const ROUNDS: Array<{ id: LdcS2RoundId; label: string; star: string }> = [
  { id: 'r1', label: 'Round 1', star: '6.4★' },
  { id: 'r2', label: 'Round 2', star: '6.6★' },
  { id: 'finals', label: 'Finals', star: '6.8★' },
  { id: 'gf', label: 'Grand Finals', star: '7.0★' },
];

const DEFAULT_MASK: Required<LdcS2Mask> = {
  align: 'top-center',
  width: 188,
  height: 44,
  offsetX: 0,
  offsetY: 0,
  opacity: 100,
};

const MASK_ALIGN_OPTIONS: Array<{ id: LdcS2MaskAlign; label: string }> = [
  { id: 'top-center', label: '顶部居中（默认）' },
  { id: 'top-right', label: '右上角（兼容其他皮肤）' },
];

const enabled = computed(() => Boolean(props.config?.enabled));
const allowEstimateAutoAward = computed(() => Boolean(props.config?.allowEstimateAutoAward));
const round = computed<LdcS2RoundId>(() => props.config?.round || 'r1');
const dataset = computed<LdcS2Dataset | null>(() => props.config?.dataset || null);
const bindings = computed<LdcS2Binding[]>(() => props.config?.bindings || []);
const mask = computed<Required<LdcS2Mask>>(() => {
  const m = props.config?.mask;
  return {
    align: m?.align === 'top-right' ? 'top-right' : 'top-center',
    width: m?.width ?? DEFAULT_MASK.width,
    height: m?.height ?? DEFAULT_MASK.height,
    offsetX: m?.offsetX ?? DEFAULT_MASK.offsetX,
    offsetY: m?.offsetY ?? DEFAULT_MASK.offsetY,
    opacity: typeof m?.opacity === 'number' && Number.isFinite(m.opacity) ? m.opacity : DEFAULT_MASK.opacity,
  };
});

// Import & static parse preview state
const fileInput = ref<HTMLInputElement>();
const parseBusy = ref(false);
const parseError = ref('');
const previewDataset = ref<LdcS2Dataset | null>(null);

async function onFileSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || parseBusy.value) return;
  if (file.size > 2 * 1024 * 1024) {
    parseError.value = '参数文件过大（最大 2 MiB）';
    return;
  }
  parseBusy.value = true;
  parseError.value = '';
  previewDataset.value = null;
  try {
    const content = await file.text();
    const response = await fetch('/api/ldc-s2/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, filename: file.name }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.dataset) {
      throw new Error(body?.error?.message || '参数文件解析失败');
    }
    previewDataset.value = body.dataset as LdcS2Dataset;
  } catch (err) {
    parseError.value = err instanceof Error ? err.message : '读取或解析失败';
  } finally {
    parseBusy.value = false;
  }
}

function confirmImport() {
  if (!previewDataset.value || props.disabled) return;
  emit('update', { dataset: previewDataset.value });
  previewDataset.value = null;
  parseError.value = '';
}

function cancelPreview() {
  previewDataset.value = null;
  parseError.value = '';
}

function clearDataset() {
  if (props.disabled) return;
  emit('update', { dataset: null });
}

// Binding analysis (mirrors server analyzeLdcBindings)
const datasetPlayers = computed(() => dataset.value?.players || []);
const byNameLower = computed(() => new Map(datasetPlayers.value.map(p => [p.name.toLowerCase(), p])));
const bindingByUid = computed(() => new Map(bindings.value.map(b => [b.osuId, b])));

interface CandidateRow {
  source: string;
  osuId: number;
  name: string;
  suggestedPlayer: string | null;
  suggestedTier: number | null;
  reason?: string;
}

const bindingAnalysis = computed(() => {
  const uidsByName = new Map<string, number[]>();
  for (const b of bindings.value) {
    const key = b.playerName.toLowerCase();
    const list = uidsByName.get(key) || [];
    list.push(b.osuId);
    uidsByName.set(key, list);
  }
  const duplicates: Array<{ playerName: string; osuIds: number[] }> = [];
  for (const [key, uids] of uidsByName.entries()) {
    if (uids.length > 1) {
      duplicates.push({ playerName: byNameLower.value.get(key)?.name || key, osuIds: uids });
    }
  }

  const missingUid: Array<{ source: string; name: string; suggestedPlayer: string | null; suggestedTier: number | null }> = [];
  const unmatched: CandidateRow[] = [];
  const matched: Array<{
    source: string;
    osuId: number;
    name: string;
    playerName: string;
    tier: number;
    multiplier: string;
    confirmed: boolean;
  }> = [];
  const seen = new Set<string>();

  const inspect = (candidate: { name?: string | null; osuId?: number | null }, source: string) => {
    const name = candidate.name?.trim() || '';
    const osuId = typeof candidate.osuId === 'number' && Number.isSafeInteger(candidate.osuId) && candidate.osuId > 0
      ? candidate.osuId
      : null;
    if (!name && osuId === null) return;
    const key = osuId !== null ? `uid:${osuId}` : `name:${source}:${name.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);

    if (osuId === null) {
      const sug = name ? byNameLower.value.get(name.toLowerCase()) || null : null;
      missingUid.push({ source, name, suggestedPlayer: sug?.name || null, suggestedTier: sug?.tier ?? null });
      return;
    }

    const existing = bindingByUid.value.get(osuId) || null;
    if (existing) {
      const param = byNameLower.value.get(existing.playerName.toLowerCase()) || null;
      if (param) {
        matched.push({
          source,
          osuId,
          name: name || param.name,
          playerName: param.name,
          tier: param.tier,
          multiplier: param.multiplier,
          confirmed: existing.confirmed,
        });
      } else {
        unmatched.push({
          source,
          osuId,
          name,
          suggestedPlayer: null,
          suggestedTier: null,
          reason: `已绑定「${existing.playerName}」但参数表中不存在`,
        });
      }
      return;
    }

    const sug = name ? byNameLower.value.get(name.toLowerCase()) || null : null;
    unmatched.push({
      source,
      osuId,
      name,
      suggestedPlayer: sug?.name || null,
      suggestedTier: sug?.tier ?? null,
      reason: sug ? '同名候选待确认' : '参数表中未找到同名选手',
    });
  };

  for (const side of ['a', 'b'] as const) {
    for (const m of props.teams[side]?.roster || []) {
      inspect(m, side === 'a' ? '红队名单' : '蓝队名单');
    }
  }
  for (const p of props.observedPlayers || []) {
    if (p.osuId && p.osuId > 0) {
      inspect(p, p.side === 'left' ? '房间红队' : p.side === 'right' ? '房间蓝队' : '房间');
    }
  }
  // Include any manually bound UIDs not currently in roster/room
  for (const b of bindings.value) {
    if (seen.has(`uid:${b.osuId}`)) continue;
    const param = byNameLower.value.get(b.playerName.toLowerCase()) || null;
    if (param) {
      matched.push({
        source: '手动绑定',
        osuId: b.osuId,
        name: param.name,
        playerName: param.name,
        tier: param.tier,
        multiplier: param.multiplier,
        confirmed: b.confirmed,
      });
    }
  }

  return { matched, unmatched, duplicates, missingUid };
});

const autoMatchableCount = computed(() =>
  bindingAnalysis.value.unmatched.filter(item => item.suggestedPlayer).length +
  bindingAnalysis.value.matched.filter(item => !item.confirmed).length,
);

function saveBindings(next: LdcS2Binding[]) {
  emit('update', { bindings: next });
}

function upsertBinding(osuId: number, playerName: string, confirmed: boolean) {
  if (props.disabled) return;
  const next = bindings.value.filter(b => b.osuId !== osuId);
  next.push({ osuId, playerName, confirmed });
  saveBindings(next);
}

function removeBinding(osuId: number) {
  if (props.disabled) return;
  saveBindings(bindings.value.filter(b => b.osuId !== osuId));
}

function autoMatchAndConfirmAll() {
  if (props.disabled) return;
  const map = new Map(bindings.value.map(b => [b.osuId, { ...b }]));
  for (const item of bindingAnalysis.value.matched) {
    map.set(item.osuId, { osuId: item.osuId, playerName: item.playerName, confirmed: true });
  }
  for (const item of bindingAnalysis.value.unmatched) {
    if (item.suggestedPlayer) {
      map.set(item.osuId, { osuId: item.osuId, playerName: item.suggestedPlayer, confirmed: true });
    }
  }
  saveBindings([...map.values()]);
}

// Manual add binding
const manualUid = ref('');
const manualPlayer = ref('');
const manualError = ref('');

function addManualBinding() {
  manualError.value = '';
  const uid = Number(manualUid.value.trim());
  if (!Number.isSafeInteger(uid) || uid <= 0) {
    manualError.value = '请输入有效的正整数 UID';
    return;
  }
  if (!manualPlayer.value) {
    manualError.value = '请选择对应的公示选手';
    return;
  }
  upsertBinding(uid, manualPlayer.value, true);
  manualUid.value = '';
  manualPlayer.value = '';
}

// Mask geometry local editor (protected from high-frequency tosu SSE snapshots while typing)
type MaskNumericField = 'width' | 'height' | 'offsetX' | 'offsetY' | 'opacity';
const maskDraft = reactive<Record<MaskNumericField, string> & { align: LdcS2MaskAlign }>({
  align: DEFAULT_MASK.align,
  width: String(DEFAULT_MASK.width),
  height: String(DEFAULT_MASK.height),
  offsetX: String(DEFAULT_MASK.offsetX),
  offsetY: String(DEFAULT_MASK.offsetY),
  opacity: String(DEFAULT_MASK.opacity),
});
const focusedMaskField = ref<MaskNumericField | null>(null);

watch(
  () => [
    mask.value.align,
    mask.value.width,
    mask.value.height,
    mask.value.offsetX,
    mask.value.offsetY,
    mask.value.opacity,
  ] as const,
  ([nextAlign, nextWidth, nextHeight, nextOffsetX, nextOffsetY, nextOpacity]) => {
    maskDraft.align = nextAlign;
    if (focusedMaskField.value !== 'width') maskDraft.width = String(nextWidth);
    if (focusedMaskField.value !== 'height') maskDraft.height = String(nextHeight);
    if (focusedMaskField.value !== 'offsetX') maskDraft.offsetX = String(nextOffsetX);
    if (focusedMaskField.value !== 'offsetY') maskDraft.offsetY = String(nextOffsetY);
    if (focusedMaskField.value !== 'opacity') maskDraft.opacity = String(nextOpacity);
  },
  { immediate: true },
);

function parseMaskField(raw: string, fallback: number, min: number, max: number) {
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function commitMask() {
  if (props.disabled) return;
  const next: Required<LdcS2Mask> = {
    align: maskDraft.align === 'top-right' ? 'top-right' : 'top-center',
    width: parseMaskField(maskDraft.width, mask.value.width, 120, 320),
    height: parseMaskField(maskDraft.height, mask.value.height, 32, 110),
    offsetX: parseMaskField(maskDraft.offsetX, mask.value.offsetX, -120, 120),
    offsetY: parseMaskField(maskDraft.offsetY, mask.value.offsetY, -30, 120),
    opacity: parseMaskField(maskDraft.opacity, mask.value.opacity, 40, 100),
  };
  maskDraft.align = next.align;
  maskDraft.width = String(next.width);
  maskDraft.height = String(next.height);
  maskDraft.offsetX = String(next.offsetX);
  maskDraft.offsetY = String(next.offsetY);
  maskDraft.opacity = String(next.opacity);
  if (
    next.align === mask.value.align &&
    next.width === mask.value.width &&
    next.height === mask.value.height &&
    next.offsetX === mask.value.offsetX &&
    next.offsetY === mask.value.offsetY &&
    next.opacity === mask.value.opacity
  ) {
    return;
  }
  emit('update', { mask: next });
}

function onMaskBlur(field: MaskNumericField) {
  if (focusedMaskField.value === field) focusedMaskField.value = null;
  commitMask();
}

function setMaskAlign(value: string | number) {
  if (props.disabled) return;
  maskDraft.align = value === 'top-right' ? 'top-right' : 'top-center';
  commitMask();
}

function resetMask() {
  if (props.disabled) return;
  focusedMaskField.value = null;
  maskDraft.align = DEFAULT_MASK.align;
  maskDraft.width = String(DEFAULT_MASK.width);
  maskDraft.height = String(DEFAULT_MASK.height);
  maskDraft.offsetX = String(DEFAULT_MASK.offsetX);
  maskDraft.offsetY = String(DEFAULT_MASK.offsetY);
  maskDraft.opacity = String(DEFAULT_MASK.opacity);
  emit('update', { mask: { ...DEFAULT_MASK } });
}

const previewSamples = computed(() => {
  const list = previewDataset.value?.players || [];
  if (!list.length) return [];
  const named = ['Ledeau_Fox', 'Sand-Star', 'YRScarlet', 'xiaolinxiaolin']
    .map(name => list.find(p => p.name === name))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  return named.length >= 2 ? named : list.slice(0, 4);
});
</script>

<template>
  <details class="setup-details ldc-setup-details" :open="enabled">
    <summary>
      LDC S2 V3.1 倍率计分
      <span class="ldc-summary-pill" :class="{ on: enabled }">
        {{ enabled ? `已开启 · ${ROUNDS.find(r => r.id === round)?.label || 'Round 1'} (${ROUNDS.find(r => r.id === round)?.star || '6.4★'})` : '默认关闭' }}
      </span>
    </summary>

    <div class="ldc-panel-body">
      <div class="ldc-top-controls">
        <label class="operator-check ldc-enable-check">
          <input
            type="checkbox"
            :checked="enabled"
            :disabled="disabled"
            @change="emit('update', { enabled: ($event.target as HTMLInputElement).checked })"
          />
          <span>启用 LDC S2 V3.1 倍率计分（正赛 4v4 ScoreV2，含 FM / TB）</span>
        </label>
        <label v-if="enabled" class="operator-check">
          <input
            type="checkbox"
            :checked="allowEstimateAutoAward"
            :disabled="disabled"
            @change="emit('update', { allowEstimateAutoAward: ($event.target as HTMLInputElement).checked })"
          />
          <span>允许按 LDC 估算自动判胜（分差 ≥ 1,000 分时自动记胜）</span>
        </label>
        <p class="operator-hint">
          开局锁定计分模式与参数，本局中修改从下一局生效。LDC 不叠加 FM EZ 或 EX。分差低于 1,000 分、阵容不全、存在未支持 Mod 或裁判补录时仍需手动记胜。
        </p>
      </div>

      <template v-if="enabled">
        <div class="setup-meta ldc-round-row">
          <label>
            比赛轮次（按目标星数选列）
            <ControlSelect
              :value="round"
              aria-label="LDC S2 比赛轮次"
              :disabled="disabled"
              @change="value => emit('update', { round: value })"
            >
              <option v-for="r in ROUNDS" :key="r.id" :value="r.id">
                {{ r.label }} · {{ r.star }} 个人线
              </option>
            </ControlSelect>
            <span class="operator-hint">严格按轮次目标难度取列，不按单图实际星数切换；每图开局自动锁定当前参数。</span>
          </label>
        </div>

        <!-- 1. Local Parameter Import & Preview -->
        <div class="ldc-subbox">
          <div class="ldc-subhead">
            <strong>1. 本地参数表导入（不打包个人资料）</strong>
            <div class="ldc-subhead-actions">
              <input
                ref="fileInput"
                type="file"
                accept=".html,.htm,.json,text/html,application/json"
                hidden
                @change="onFileSelected"
              />
              <button type="button" class="btn-xs" :disabled="disabled || parseBusy" @click="fileInput?.click()">
                {{ parseBusy ? '解析中…' : dataset ? '重新导入 HTML / JSON' : '导入 V3.1 HTML / JSON' }}
              </button>
              <button v-if="dataset" type="button" class="btn-xs btn-danger-ghost" :disabled="disabled" @click="clearDataset">
                清空参数
              </button>
            </div>
          </div>

          <p v-if="parseError" class="ldc-error" role="alert">{{ parseError }}</p>

          <div v-if="previewDataset" class="ldc-preview-card" data-ldc-import-preview>
            <div class="ldc-preview-head">
              <strong>导入预览：{{ previewDataset.sourceName }}</strong>
              <span class="pill" :class="previewDataset.precisionMode === 'official-exact' ? 'live' : 'ranking'">
                {{ previewDataset.precisionMode === 'official-exact' ? '正式完整精度' : '公示预估（禁止自动判胜）' }}
              </span>
            </div>
            <div class="ldc-counts-row">
              <span>T1: <b>{{ previewDataset.counts[1] }}</b></span>
              <span>T2: <b>{{ previewDataset.counts[2] }}</b></span>
              <span>T3: <b>{{ previewDataset.counts[3] }}</b></span>
              <span>T4: <b>{{ previewDataset.counts[4] }}</b></span>
              <span>合计: <b>{{ previewDataset.counts.total }}</b> 人</span>
              <span v-if="previewDataset.countsMatchExpected" class="ldc-ok-badge">✓ 符合 V3.1 (24/24/24/25)</span>
            </div>
            <table class="ldc-mini-table">
              <thead>
                <tr>
                  <th>选手</th><th>Tier</th><th>基础倍率</th><th>6.4★</th><th>6.6★</th><th>6.8★</th><th>7.0★</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in previewSamples" :key="p.name">
                  <td>{{ p.name }}</td>
                  <td>T{{ p.tier }}</td>
                  <td class="mono">{{ p.multiplier }}</td>
                  <td class="mono">{{ Number(p.personalLines.r1).toLocaleString('en-US') }}</td>
                  <td class="mono">{{ Number(p.personalLines.r2).toLocaleString('en-US') }}</td>
                  <td class="mono">{{ Number(p.personalLines.finals).toLocaleString('en-US') }}</td>
                  <td class="mono">{{ Number(p.personalLines.gf).toLocaleString('en-US') }}</td>
                </tr>
              </tbody>
            </table>
            <div class="ldc-preview-actions">
              <button type="button" class="btn-xs btn-primary" :disabled="disabled" @click="confirmImport">确认导入参数</button>
              <button type="button" class="btn-xs" @click="cancelPreview">取消</button>
            </div>
          </div>

          <div v-else-if="dataset" class="ldc-loaded-summary" data-ldc-dataset-summary>
            <span>
              已载入 <b>{{ dataset.sourceName }}</b> ·
              T1={{ dataset.counts[1] }} / T2={{ dataset.counts[2] }} / T3={{ dataset.counts[3] }} / T4={{ dataset.counts[4] }}（共 {{ dataset.counts.total }} 人）
            </span>
            <span class="pill" :class="dataset.precisionMode === 'official-exact' ? 'live' : 'ranking'">
              {{ dataset.precisionMode === 'official-exact' ? '正式完整精度' : '公示预估' }}
            </span>
          </div>
          <p v-else class="operator-hint">
            支持静态解析 <code>LDC-S2全员曲线与追分v3.1.html</code>（不执行页面脚本，自动校验 T1–T4 为 24/24/24/25 共 97 人）或正式完整精度 JSON。公示名单仅用于参数查表，不覆盖实际选秀队伍名单。
          </p>
        </div>

        <!-- 2. UID Binding & Verification -->
        <div v-if="dataset" class="ldc-subbox">
          <div class="ldc-subhead">
            <strong>2. UID 绑定核对（换槽跟随 UID，窗口按 ipcId）</strong>
            <button
              v-if="autoMatchableCount > 0"
              type="button"
              class="btn-xs btn-primary"
              :disabled="disabled"
              @click="autoMatchAndConfirmAll"
            >
              确认全部同名匹配（{{ autoMatchableCount }}）
            </button>
          </div>

          <!-- Duplicates alert -->
          <div v-if="bindingAnalysis.duplicates.length" class="ldc-warn-box">
            <strong>重复绑定警告：</strong>
            <span v-for="d in bindingAnalysis.duplicates" :key="d.playerName">
              「{{ d.playerName }}」绑定了多个 UID（{{ d.osuIds.join(', ') }}）
            </span>
          </div>

          <!-- Matched / Confirmed bindings -->
          <div v-if="bindingAnalysis.matched.length" class="ldc-bind-section">
            <div class="ldc-bind-label">已绑定 / 待确认（{{ bindingAnalysis.matched.length }}）</div>
            <table class="ldc-mini-table">
              <thead>
                <tr>
                  <th>确认</th><th>来源</th><th>UID</th><th>名单/房间名</th><th>公示选手</th><th>Tier</th><th>基础倍率</th><th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in bindingAnalysis.matched" :key="row.osuId">
                  <td>
                    <input
                      type="checkbox"
                      :checked="row.confirmed"
                      :disabled="disabled"
                      :aria-label="`确认绑定 ${row.playerName}`"
                      @change="upsertBinding(row.osuId, row.playerName, ($event.target as HTMLInputElement).checked)"
                    />
                  </td>
                  <td>{{ row.source }}</td>
                  <td class="mono">{{ row.osuId }}</td>
                  <td>{{ row.name }}</td>
                  <td>
                    <select
                      :value="row.playerName"
                      :disabled="disabled"
                      class="ldc-inline-select"
                      @change="upsertBinding(row.osuId, ($event.target as HTMLSelectElement).value, true)"
                    >
                      <option v-for="p in datasetPlayers" :key="p.name" :value="p.name">
                        {{ p.name }} (T{{ p.tier }})
                      </option>
                    </select>
                  </td>
                  <td>T{{ row.tier }}</td>
                  <td class="mono">{{ row.multiplier }}</td>
                  <td>
                    <button type="button" class="btn-xs btn-danger-ghost" :disabled="disabled" @click="removeBinding(row.osuId)">解绑</button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- Unmatched records -->
          <div v-if="bindingAnalysis.unmatched.length" class="ldc-bind-section">
            <div class="ldc-bind-label warn">未匹配 / 待绑定（{{ bindingAnalysis.unmatched.length }}）</div>
            <table class="ldc-mini-table">
              <thead>
                <tr><th>来源</th><th>UID</th><th>用户名</th><th>状态 / 绑定到公示选手</th></tr>
              </thead>
              <tbody>
                <tr v-for="row in bindingAnalysis.unmatched" :key="row.osuId">
                  <td>{{ row.source }}</td>
                  <td class="mono">{{ row.osuId }}</td>
                  <td>{{ row.name || '—' }}</td>
                  <td class="ldc-bind-action-cell">
                    <button
                      v-if="row.suggestedPlayer"
                      type="button"
                      class="btn-xs btn-primary"
                      :disabled="disabled"
                      @click="upsertBinding(row.osuId, row.suggestedPlayer!, true)"
                    >
                      确认匹配 {{ row.suggestedPlayer }} (T{{ row.suggestedTier }})
                    </button>
                    <select
                      class="ldc-inline-select"
                      :disabled="disabled"
                      value=""
                      @change="($event.target as HTMLSelectElement).value && upsertBinding(row.osuId, ($event.target as HTMLSelectElement).value, true)"
                    >
                      <option value="">手动选择公示选手…</option>
                      <option v-for="p in datasetPlayers" :key="p.name" :value="p.name">
                        {{ p.name }} (T{{ p.tier }} · {{ p.multiplier }})
                      </option>
                    </select>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- Missing UID records -->
          <div v-if="bindingAnalysis.missingUid.length" class="ldc-bind-section">
            <div class="ldc-bind-label warn">缺失 UID 记录（{{ bindingAnalysis.missingUid.length }}）</div>
            <ul class="ldc-missing-list">
              <li v-for="row in bindingAnalysis.missingUid" :key="`${row.source}-${row.name}`">
                <b>{{ row.source }}</b> · {{ row.name }}
                <span v-if="row.suggestedPlayer">（公示候选：{{ row.suggestedPlayer }} · T{{ row.suggestedTier }}，请在上方名单补齐 UID 或下方手动绑定）</span>
                <span v-else>（未填 UID 且参数表无同名选手）</span>
              </li>
            </ul>
          </div>

          <!-- Manual UID binding form -->
          <div class="ldc-manual-bind">
            <input
              v-model="manualUid"
              type="text"
              inputmode="numeric"
              placeholder="手动输入 osu! UID"
              aria-label="手动绑定 UID"
              :disabled="disabled"
            />
            <select v-model="manualPlayer" aria-label="选择 LDC 公示选手" :disabled="disabled">
              <option value="">选择公示选手…</option>
              <option v-for="p in datasetPlayers" :key="p.name" :value="p.name">
                {{ p.name }} · T{{ p.tier }} · {{ p.multiplier }}×
              </option>
            </select>
            <button type="button" class="btn-xs" :disabled="disabled" @click="addManualBinding">添加绑定</button>
          </div>
          <p v-if="manualError" class="ldc-error">{{ manualError }}</p>
        </div>

        <!-- 3. Centralized Score Mask Calibration -->
        <div class="ldc-subbox">
          <div class="ldc-subhead">
            <strong>3. 个人计分板遮罩</strong>
            <button type="button" class="btn-xs" :disabled="disabled" @click="resetMask">恢复默认值</button>
          </div>
          <div class="ldc-mask-align-row">
            <label>
              定位方式
              <ControlSelect
                :value="maskDraft.align"
                aria-label="个人计分板定位方式"
                :disabled="disabled"
                @change="setMaskAlign"
              >
                <option v-for="opt in MASK_ALIGN_OPTIONS" :key="opt.id" :value="opt.id">
                  {{ opt.label }}
                </option>
              </ControlSelect>
            </label>
            <label>
              不透明度 (%)
              <input v-model="maskDraft.opacity" type="number" min="40" max="100" step="2" :disabled="disabled" @focus="focusedMaskField = 'opacity'" @blur="onMaskBlur('opacity')" @change="commitMask" @keydown.enter="commitMask" />
            </label>
          </div>
          <div class="ldc-mask-grid">
            <label>遮罩宽度 (px)<input v-model="maskDraft.width" type="number" min="120" max="320" step="2" :disabled="disabled" @focus="focusedMaskField = 'width'" @blur="onMaskBlur('width')" @change="commitMask" @keydown.enter="commitMask" /></label>
            <label>遮罩高度 (px)<input v-model="maskDraft.height" type="number" min="32" max="110" step="2" :disabled="disabled" @focus="focusedMaskField = 'height'" @blur="onMaskBlur('height')" @change="commitMask" @keydown.enter="commitMask" /></label>
            <label>水平偏移 (px)<input v-model="maskDraft.offsetX" type="number" min="-120" max="120" step="1" :disabled="disabled" @focus="focusedMaskField = 'offsetX'" @blur="onMaskBlur('offsetX')" @change="commitMask" @keydown.enter="commitMask" /></label>
            <label>垂直偏移 (px)<input v-model="maskDraft.offsetY" type="number" min="-30" max="120" step="1" :disabled="disabled" @focus="focusedMaskField = 'offsetY'" @blur="onMaskBlur('offsetY')" @change="commitMask" @keydown.enter="commitMask" /></label>
          </div>
          <p class="operator-hint">
            水平偏移按当前定位锚点计算（正值向右、负值向左），垂直偏移正值向下。默认尺寸按 4:3（480×360）校准，16:9 自动按窗口高度缩放高度以避开原生 ACC。
          </p>
        </div>
      </template>
    </div>
  </details>
</template>
