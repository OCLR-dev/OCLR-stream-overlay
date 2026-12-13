<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { ShowcaseSnapshot, WebsitePoolSelection } from '../showcase';
import { replayLabel, useShowcaseReplays } from '../showcaseReplays';
import { useObsControl } from '../obsControl';
import { useObsProgram } from '../obsProgram';
import { inDesktopLauncher } from '../desktopHost';
import { modColorStyle } from '../modColors';
import type { MapInfoSource } from '../mapInfo';
import ShowcaseCanvas from './ShowcaseCanvas.vue';
import ShowcaseWebsite from './ShowcaseWebsite.vue';
import ObsSettings from './ObsSettings.vue';
import '../control.css';

const props = defineProps<{
  snapshot: ShowcaseSnapshot | null;
  connection: string;
  busy: boolean;
  error: string;
  source: MapInfoSource;
  playbackStatus: string;
  command: (type: 'pool-text' | 'use-loaded-pool' | 'stage-label' | 'import-website', fields?: Record<string, unknown>) => Promise<boolean>;
  clearError: () => void;
}>();

const desktopMode = inDesktopLauncher;
const page = ref<'live' | 'setup'>('live');
const setupTab = ref<'pool' | 'obs'>('pool');
const queueTab = ref<'all' | 'unshown' | 'missing'>('all');
const modFilter = ref('ALL');
const previewMode = ref<'obs' | 'clean'>('obs');
const zoomDialog = ref<HTMLDialogElement>();
const zoomOpen = ref(false);

const obs = useObsControl();
const { area: programArea, connected: obsConnected, image: programImage, message: programMessage, streamLabel, recordLabel } = useObsProgram(obs);
const { list, busy: replayBusy, online: replayOnline, error: replayError, replayCommand } = useShowcaseReplays(true);

const replays = computed(() => list.value?.poolToken === props.snapshot?.poolToken ? list.value : null);
const rows = computed(() => new Map(replays.value?.rows.map(row => [row.slotId, row])));
const replayCache = computed(() => replays.value?.cache);
const replayLocked = computed(() => !replays.value || !replayOnline.value || replayBusy.value || props.busy ||
  replays.value.status === 'refreshing' || ['loading', 'waiting', 'playing'].includes(replays.value.playback.phase));
const slotLabel = (id: string | null | undefined) => props.snapshot?.pool.find(slot => slot.id === id)?.label;
const slotEntry = (id: string | null | undefined) => props.snapshot?.pool.find(slot => slot.id === id) || null;

const pool = computed(() => props.snapshot?.pool || []);
const localDialog = ref<HTMLDialogElement>();
const localLabel = ref('');
const localPosition = ref(0);
const hasLocal = computed(() => replays.value?.rows.some(row => row.options.some(option => option.local)));

const removeDialog = ref<HTMLDialogElement>();
const removing = ref('');
function removeLocal(slotId: string) {
  removing.value = slotId;
  removeDialog.value?.showModal();
}

function openLocal() {
  localDialog.value?.querySelectorAll<HTMLInputElement>('input[type=file]').forEach(field => { field.value = ''; });
  localLabel.value = '';
  localPosition.value = pool.value.length;
  replayError.value = '';
  localDialog.value?.showModal();
}

async function addLocal(event: Event) {
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  data.set('label', localLabel.value.trim().toUpperCase());
  await replayCommand('add-map', {}, data);
  if (replayError.value) return;
  localDialog.value?.close();
  queueTab.value = 'all';
  modFilter.value = 'ALL';
  showToast('已添加本地谱面和回放');
}

let checkedToken: string | undefined;
watch([replays, replayLocked], ([state, locked]) => {
  if (!state || locked || !hasLocal.value || checkedToken === state.poolToken) return;
  checkedToken = state.poolToken;
  if (state.rows.some(row => row.localIssue === undefined && row.options.some(option => option.local))) {
    void replayCommand('check-local');
  }
});

const shownSet = computed(() => new Set(props.snapshot?.transition?.shown || []));
const shownCount = computed(() => pool.value.filter(map => shownSet.value.has(map.id)).length);
const missingCount = computed(() => pool.value.filter(map => !rows.value.get(map.id)?.options.length).length);
const readyReplayCount = computed(() => pool.value.length - missingCount.value);
const unshownCount = computed(() => pool.value.length - shownCount.value);

const availableMods = computed(() => {
  const mods: string[] = [];
  for (const map of pool.value) {
    if (map.mod && !mods.includes(map.mod)) mods.push(map.mod);
  }
  return mods;
});
watch(availableMods, mods => {
  if (modFilter.value !== 'ALL' && !mods.includes(modFilter.value)) modFilter.value = 'ALL';
});

const filteredPool = computed(() => pool.value.filter(map => {
  if (queueTab.value === 'unshown' && shownSet.value.has(map.id)) return false;
  if (queueTab.value === 'missing' && (rows.value.get(map.id)?.options.length || 0) > 0) return false;
  if (modFilter.value !== 'ALL' && map.mod !== modFilter.value) return false;
  return true;
}));

const currentMapDisplay = computed(() => {
  const s = props.snapshot;
  if (props.connection === 'synced' && s?.currentMap) return s.currentMap;
  const activeSlot = slotEntry(replays.value?.playback.slotId) || slotEntry(replays.value?.nextSlot);
  return activeSlot;
});
const nextSlotLabel = computed(() => slotLabel(replays.value?.nextSlot) || '');

const transition = computed(() => obs.state?.showcaseTransition);
const transitionStatus = computed(() => {
  const state = transition.value;
  if (!obsConnected.value) return '连接本机 OBS 后可控制自动过场与遮罩。';
  if (!obs.state?.showcase) return '请先在 OBS 中创建 OCLR · Showcase 场景。';
  if (!state?.configured) return '将遮罩置于游戏采集上方，加载回放时自动遮挡。';
  if (!state.active) return '请将 OBS 节目画面切换到 OCLR · Showcase。';
  if (state.error) return state.error;
  if (state.covered !== (state.phase === 'covered')) return '正在确认 OBS 遮罩…';
  return {
    covered: '遮挡已确认，可从演示图池播放下一张。',
    playing: '回放正在播出，结算后将自动拉起遮罩。',
    results: '正在展示本图成绩，结束后自动遮挡。',
    manual: '手动显示中。点「立即遮挡」恢复自动过场。',
  }[state.phase];
});

const gateBadge = computed(() => {
  const state = transition.value;
  const phase = replays.value?.playback.phase;
  if (props.snapshot?.sourceStatus === 'tourney') return { cls: 'danger-pill', label: 'Tourney 冲突' };
  if (phase === 'loading') return { cls: 'ranking', label: '准备回放' };
  if (phase === 'waiting') return { cls: 'ranking', label: '等待回放' };
  if (phase === 'playing') return { cls: 'ranking', label: '回放播出中' };
  if (state?.configured && state.active) {
    if (state.error) return { cls: 'danger-pill', label: '过场异常' };
    if (state.covered !== (state.phase === 'covered')) return { cls: 'ranking', label: '确认遮罩中' };
    if (state.phase === 'covered') return { cls: 'live', label: '遮挡已确认' };
    if (state.phase === 'playing') return { cls: 'ranking', label: '回放播出中' };
    if (state.phase === 'results') return { cls: 'ex', label: '结算展示中' };
    if (state.phase === 'manual') return { cls: 'ranking', label: '手动显示中' };
  }
  if (replays.value?.gate === 'ready') return { cls: 'live', label: '遮挡已确认' };
  if (replays.value?.gate === 'cover') return { cls: 'ranking', label: '等待遮挡' };
  return { cls: 'muted-pill', label: '过场未启用' };
});

const clientDotClass = computed(() => {
  if (props.connection !== 'synced') return 'warn';
  const status = props.snapshot?.sourceStatus;
  if (status === 'matched') return '';
  if (status === 'tourney' || status === 'unavailable') return 'danger';
  return 'warn';
});
const obsDotClass = computed(() => {
  if (obsConnected.value) return '';
  if (obs.state?.phase === 'offline') return 'danger';
  return 'warn';
});

const replayStatus = computed(() => {
  const state = replays.value;
  if (!state) return '正在连接回放清单…';
  const { phase, slotId, message } = state.playback;
  const slot = slotLabel(slotId);
  if (phase === 'loading') return `${slot} · 正在准备回放文件…`;
  if (phase === 'waiting') return `${slot} · 等待 osu! 开始回放`;
  if (phase === 'playing') return `${slot} · 正在播放`;
  if (phase === 'failed') return `${slot} · ${message}`;
  if (!state.nextSlot && phase === 'completed') return '已到清单末尾。可重播本张或点选其他 Slot。';
  if (state.gate === 'off') return '请将 Showcase 切到 OBS 节目画面并启用自动过场。';
  if (state.gate === 'cover') return '等待 OBS 遮挡确认…';
  return state.nextSlot ? `下一张 ${slotLabel(state.nextSlot)} · 遮挡已确认` : '';
});

const alertBanner = computed<{ tone: '' | 'gold' | 'danger'; text: string; actionLabel?: string; action?: () => void } | null>(() => {
  const err = props.error || props.snapshot?.error || replayError.value || replays.value?.message;
  if (err) return { tone: 'danger', text: err };
  if (props.connection !== 'synced') return { tone: '', text: '正在连接本机 Showcase 服务…' };
  const s = props.snapshot;
  if (s?.sourceStatus === 'tourney') {
    return {
      tone: 'danger',
      text: 'tosu 正在读取 osu!Tourney。请关闭 Tourney 客户端，再打开普通 osu!Stable。',
      actionLabel: '检查 OBS 设置',
      action: () => openSetup('obs'),
    };
  }
  if (s?.sourceStatus === 'ambiguous') {
    return { tone: '', text: '当前谱面对应多个 Slot，请核对图池列表；播出 Slot 显示 —。', actionLabel: '编辑图池', action: () => openSetup('pool') };
  }
  if (s?.sourceStatus === 'unmatched' && pool.value.length) {
    return { tone: '', text: '当前客户端谱面不在演示图池中，播出 Slot 显示 —。' };
  }
  if (pool.value.length && replays.value?.gate === 'off') {
    return {
      tone: '',
      text: '请将 Showcase 切到 OBS 节目画面并启用自动过场，遮挡确认后即可从图池一键播放。',
      actionLabel: '前往 OBS 配置',
      action: () => openSetup('obs'),
    };
  }
  if (pool.value.length && replays.value?.gate === 'cover') {
    return { tone: 'gold', text: '正在等待 OBS 遮挡确认…' };
  }
  return null;
});

const setupAttention = computed(() => {
  const list: string[] = [];
  if (!pool.value.length) list.push('尚未录入或导入演示图池');
  else if (missingCount.value) list.push(`有 ${missingCount.value} 个 Slot 尚未关联 .osr 回放`);
  if (replayCache.value?.total && replayCache.value.ready < replayCache.value.total) {
    list.push(`网站回放已缓存 ${replayCache.value.ready}/${replayCache.value.total}，建议开播前提前缓存`);
  }
  if (!obsConnected.value) list.push('尚未连接本机 OBS');
  else if (!obs.state?.showcase) list.push('尚未创建 OCLR · Showcase 场景');
  else if (!transition.value?.configured) list.push('尚未启用自动过场遮罩');
  if (props.snapshot?.sourceStatus === 'tourney') list.push('tosu 正在读取 osu!Tourney，需改用普通 osu!Stable');
  return list;
});

const feedback = ref('');
const feedbackVisible = ref(false);
let toastTimer: ReturnType<typeof setTimeout>;
function showToast(text: string) {
  feedback.value = text;
  feedbackVisible.value = true;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { feedbackVisible.value = false; }, 2400);
}

function openSetup(tab: 'pool' | 'obs') {
  page.value = 'setup';
  setupTab.value = tab;
}
function openZoomPreview() {
  zoomOpen.value = true;
  void nextTick(() => {
    if (zoomDialog.value && !zoomDialog.value.open) zoomDialog.value.showModal();
  });
}
function closeZoomPreview() {
  zoomDialog.value?.close();
  zoomOpen.value = false;
}

let autoRefreshed: string | undefined;
watch([replays, replayOnline, () => props.busy, replayBusy], ([state, online, poolBusy, listBusy]) => {
  if (!state || !online || poolBusy || listBusy || state.status !== 'unread' || autoRefreshed === state.poolToken) return;
  autoRefreshed = state.poolToken;
  void replayCommand('refresh');
});

async function playReplay(action: 'play' | 'repeat') {
  const state = replays.value;
  if (!state) return;
  const slotId = action === 'repeat' ? state.playback.slotId : state.nextSlot;
  if (slotId && !rows.value.get(slotId)?.selectedId) {
    queueTab.value = 'all';
    modFilter.value = 'ALL';
    await nextTick();
    const item = poolList.value?.querySelector<HTMLElement>(`[data-slot="${CSS.escape(slotId)}"]`);
    item?.scrollIntoView({ block: 'nearest' });
  }
  await replayCommand(action, { slotId, replayId: slotId ? rows.value.get(slotId)?.selectedId ?? null : null, generation: state.generation });
}

async function setNextSlot(slotId: string, label: string) {
  await replayCommand('next', { slotId });
  if (!replayError.value) showToast(`已将 ${label} 设为下一张`);
}

async function quickObsCoverToggle() {
  const state = transition.value;
  if (!state?.configured || !state.active) {
    openSetup('obs');
    return;
  }
  const isCovered = state.covered === true && state.phase === 'covered';
  const ok = await obs.act(isCovered ? 'reveal-showcase' : 'cover-showcase');
  if (ok) showToast(isCovered ? '已手动揭开画面' : '已发送立即遮挡');
}

const dropSlot = ref<string | null>(null);
function dragReplay(event: DragEvent, slotId: string) {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = replayLocked.value ? 'none' : 'copy';
  if (!replayLocked.value) dropSlot.value = slotId;
}
function dropReplay(event: DragEvent, slotId: string) {
  dropSlot.value = null;
  if (!replayLocked.value) attachReplay(event.dataTransfer?.files, slotId);
}
function attachReplay(files: FileList | null | undefined, slotId: string) {
  if (files?.length !== 1) { replayError.value = '请为这个 Slot 选择一份 .osr 文件。'; return; }
  const file = files.item(0)!;
  if (!/\.osr$/i.test(file.name) || file.size > 8 * 1024 * 1024) {
    replayError.value = '请选择 .osr 文件，最大 8 MiB。';
    return;
  }
  void replayCommand('attach', { slotId }, file).then(() => {
    if (!replayError.value) showToast(`已为 ${slotLabel(slotId) || slotId} 关联本地回放`);
  });
}
function inputReplay(event: Event, slotId: string) {
  const input = event.target as HTMLInputElement;
  if (input.files?.length) attachReplay(input.files, slotId);
  input.value = '';
}
function chooseFile(event: MouseEvent) {
  ((event.currentTarget as HTMLButtonElement).nextElementSibling as HTMLInputElement)?.click();
}

const poolList = ref<HTMLElement | null>(null);
const poolDraft = ref('');
const dirty = ref(false);
const poolFeedback = ref('');
const importingWebsite = ref(false);
const stageDraft = ref('');
const stageDirty = ref(false);
const stageFeedback = ref('');
let editRevision = 0;
let stageRevision = 0;
let pending: ReturnType<typeof setTimeout>;
let pendingStage: ReturnType<typeof setTimeout>;

watch(() => props.snapshot?.poolText, value => { if (!dirty.value && value !== undefined) poolDraft.value = value; }, { immediate: true });
watch(() => props.snapshot?.stageLabel, value => { if (!stageDirty.value && value !== undefined) stageDraft.value = value; }, { immediate: true });

async function syncPool() {
  clearTimeout(pending);
  if (!dirty.value) return;
  if (props.connection !== 'synced') { poolFeedback.value = '等待连接恢复后自动同步'; return; }
  if (props.busy) { pending = setTimeout(() => { void syncPool(); }, 300); return; }
  const revision = editRevision;
  const ok = await props.command('pool-text', { text: poolDraft.value });
  if (revision !== editRevision) { pending = setTimeout(() => { void syncPool(); }, 450); return; }
  if (ok) { dirty.value = false; poolDraft.value = props.snapshot?.poolText || ''; poolFeedback.value = '图池已自动同步'; }
}
function editPool() {
  editRevision++; dirty.value = true; poolFeedback.value = '停止输入后自动同步'; props.clearError();
  clearTimeout(pending);
  pending = setTimeout(() => { void syncPool(); }, 450);
}
async function syncStage() {
  clearTimeout(pendingStage);
  if (!stageDirty.value) return;
  if (props.connection !== 'synced') { stageFeedback.value = '等待连接恢复后自动同步'; return; }
  if (props.busy) { pendingStage = setTimeout(() => { void syncStage(); }, 300); return; }
  const revision = stageRevision;
  const ok = await props.command('stage-label', { value: stageDraft.value });
  if (revision !== stageRevision) { pendingStage = setTimeout(() => { void syncStage(); }, 450); return; }
  if (ok) { stageDirty.value = false; stageDraft.value = props.snapshot?.stageLabel || ''; stageFeedback.value = 'Stage 已自动同步'; }
  else stageFeedback.value = 'Stage 未同步，请检查输入或连接';
}
function editStage() {
  stageRevision++; stageDirty.value = true; stageFeedback.value = '停止输入后自动同步'; props.clearError();
  clearTimeout(pendingStage);
  pendingStage = setTimeout(() => { void syncStage(); }, 450);
}
async function importWebsitePool(selection: WebsitePoolSelection) {
  if (dirty.value || importingWebsite.value) return false;
  const revision = stageRevision;
  importingWebsite.value = true;
  try {
    const ok = await props.command('import-website', { ...selection });
    if (ok) {
      poolFeedback.value = '已更新 Showcase 图池';
      showToast('已导入 OCLR 网站图池');
      if (revision === stageRevision) {
        clearTimeout(pendingStage);
        stageDirty.value = false;
        stageDraft.value = props.snapshot?.stageLabel || '';
        stageFeedback.value = '';
      }
    }
    return ok;
  } finally { importingWebsite.value = false; }
}
async function copyLoadedPool() {
  const revision = ++editRevision;
  clearTimeout(pending);
  if (await props.command('use-loaded-pool', { loadedPoolToken: props.snapshot?.loadedPoolToken })) {
    if (revision !== editRevision) { void syncPool(); return; }
    dirty.value = false; poolDraft.value = props.snapshot?.poolText || ''; poolFeedback.value = '已复制到 Showcase 图池';
    showToast('已复制控制台已加载图池');
  }
}

watch([() => props.connection === 'synced' ? props.snapshot?.matchedId : null,
  () => pool.value.map(map => map.id).join(',')], async ([id]) => {
  if (!id || page.value !== 'live') return;
  await nextTick();
  const list = poolList.value;
  const item = list?.querySelector<HTMLElement>('li[aria-current="true"]');
  if (!list || !item) return;
  // Move only this scroll container; keep the page, input focus and caret still.
  const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop - list.clientTop;
  const bottom = top + item.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 4);
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 4;
});

watch(() => props.connection, value => {
  if (value !== 'synced') return;
  if (dirty.value) void syncPool();
  if (stageDirty.value) void syncStage();
});

onMounted(() => {
  document.body.classList.add('is-control', 'is-showcase-console');
});
onUnmounted(() => {
  clearTimeout(pending);
  clearTimeout(pendingStage);
  clearTimeout(toastTimer);
  document.body.classList.remove('is-control', 'is-showcase-console');
});
</script>

<template>
  <main class="console-app showcase-console" :class="{ 'is-desktop': desktopMode }">
    <!-- 1. Single Unified Top Command Bar -->
    <header class="topbar showcase-topbar">
      <div class="topbar-left">
        <span v-if="!desktopMode" class="brand-chip">OCLR SHOWCASE</span>
        <div class="seg-nav" role="group" aria-label="Showcase 页面">
          <button type="button" :aria-pressed="page === 'live'" :class="{ active: page === 'live' }" @click="page = 'live'">演示现场</button>
          <button type="button" :aria-pressed="page === 'setup'" :class="{ active: page === 'setup' }" @click="page = 'setup'">演示配置</button>
        </div>
        <a v-if="!desktopMode" class="top-link" href="/control" data-desktop-page="control">直播控制台 ↗</a>
        <a class="top-link" href="/showcase?clean=1" data-desktop-link="showcase-output" target="_blank" rel="noopener">播出画面 ↗</a>
        <a class="top-link" href="/showcase?cover-demo=1" data-desktop-link="showcase-demo" target="_blank" rel="noopener">测试过场 ↗</a>
      </div>

      <!-- Center Showcase Stage & Progress Strip -->
      <div class="showcase-top-center" aria-label="Showcase 演示进度">
        <div class="stage-chip" :title="snapshot?.stageLabel || '未设置 Stage，留空隐藏'">
          <small>STAGE</small>
          <strong>{{ snapshot?.stageLabel || '未设置 Stage' }}</strong>
        </div>
        <div v-if="pool.length" class="progress-cluster">
          <span class="progress-count">{{ shownCount }} <span>/ {{ pool.length }} 已播</span></span>
          <div class="progress-segs" aria-hidden="true">
            <span v-for="map in pool" :key="map.id" class="progress-seg" :class="{
              current: connection === 'synced' && snapshot?.matchedId === map.id,
              next: replays?.nextSlot === map.id && !(connection === 'synced' && snapshot?.matchedId === map.id),
              shown: shownSet.has(map.id) && !(connection === 'synced' && snapshot?.matchedId === map.id) && replays?.nextSlot !== map.id,
              missing: !rows.get(map.id)?.options.length && !shownSet.has(map.id) && replays?.nextSlot !== map.id,
            }" :title="map.label"></span>
          </div>
        </div>
        <span class="pill" :class="gateBadge.cls">{{ gateBadge.label }}</span>
      </div>

      <!-- Right Top Utilities -->
      <div class="topbar-right">
        <button type="button" class="status-dot-btn" :title="playbackStatus" @click="showToast(playbackStatus)">
          <span class="dot" :class="clientDotClass"></span>osu!Stable
        </button>
        <button type="button" class="status-dot-btn" :title="obs.status" @click="openSetup('obs')">
          <span class="dot" :class="obsDotClass"></span>OBS
        </button>
        <template v-if="obsConnected && transition?.configured && transition.active">
          <span class="topbar-divider" aria-hidden="true"></span>
          <button type="button" class="btn-cover-quick" :class="{ 'is-covered': transition.covered === true && transition.phase === 'covered' }"
            :disabled="!!obs.pending" @click="quickObsCoverToggle">
            {{ transition.covered === true && transition.phase === 'covered' ? '已遮挡 · 手动显示' : '立即遮挡' }}
          </button>
        </template>
      </div>
    </header>

    <!-- Non-blocking Alert Strip -->
    <div v-if="alertBanner" class="alert-strip" :class="alertBanner.tone" role="alert">
      <span>{{ alertBanner.text }}</span>
      <button v-if="alertBanner.actionLabel && alertBanner.action" type="button" @click="alertBanner.action()">{{ alertBanner.actionLabel }}</button>
    </div>

    <!-- Setup Page -->
    <div v-if="page === 'setup'" class="setup-view">
      <div class="setup-main">
        <div class="setup-tabs showcase-setup-tabs" role="tablist" aria-label="Showcase 配置类别">
          <button id="showcase-tab-pool" type="button" role="tab" :aria-selected="setupTab === 'pool'" :class="{ active: setupTab === 'pool' }" @click="setupTab = 'pool'">
            <strong>图池与 Stage</strong>
            <small>{{ snapshot?.websitePool ? `${snapshot.websitePool.edition.toUpperCase()} 网站导入` : '手工 / 控制台图池' }} · {{ pool.length }} 张谱面</small>
          </button>
          <button id="showcase-tab-obs" type="button" role="tab" :aria-selected="setupTab === 'obs'" :class="{ active: setupTab === 'obs' }" @click="setupTab = 'obs'">
            <strong>OBS 场景与弹幕</strong>
            <small>{{ obs.status }}</small>
          </button>
        </div>

        <section v-show="setupTab === 'pool'" class="card setup-card" aria-labelledby="showcase-pool-config-heading">
          <div class="operator-section-head">
            <h3 id="showcase-pool-config-heading">演示图池与 Stage 配置</h3>
            <span class="setup-badge">{{ snapshot?.websitePool ? `${snapshot.websitePool.edition.toUpperCase()} · ${snapshot.websitePool.name}` : '本机 / 手工图池' }}</span>
          </div>

          <label class="showcase-stage-field">当前 Stage
            <input v-model="stageDraft" type="text" maxlength="80" :disabled="connection !== 'synced'" :aria-invalid="stageDirty && !!error"
              placeholder="例如：32强、半决赛、决赛" aria-describedby="showcase-stage-feedback" @input="editStage" @blur="syncStage">
            <span id="showcase-stage-feedback" class="operator-hint" role="status">{{ stageFeedback || '顶部居中显示，留空隐藏' }}</span>
          </label>

          <ShowcaseWebsite :can-import="connection === 'synced' && !busy && !dirty" :import-pool="importWebsitePool" />

          <section class="operator-import showcase-manual-pool" aria-labelledby="showcase-manual-pool-heading">
            <div class="operator-section-head">
              <h3 id="showcase-manual-pool-heading">手动编辑 / 复用控制台图池</h3>
              <button type="button" class="btn-xs" :disabled="busy || connection !== 'synced' || !snapshot?.loadedPoolCount" @click="copyLoadedPool">
                复制控制台已加载图池<template v-if="snapshot?.loadedPoolCount">（{{ snapshot.loadedPoolCount }} 张）</template>
              </button>
            </div>
            <label class="showcase-pool-input">每行「Slot 谱面ID或链接 标题（可选）」
              <textarea v-model="poolDraft" rows="8" spellcheck="false" :disabled="connection !== 'synced' || importingWebsite"
                placeholder="NM1 谱面ID&#10;HD1 https://osu.ppy.sh/beatmaps/具体难度ID"
                aria-describedby="showcase-pool-feedback" :aria-invalid="dirty && !!error" @input="editPool" @blur="syncPool"></textarea>
            </label>
            <p class="operator-hint">添加无 BID 的谱面，请到「演示现场」点「＋ 添加本地谱面」。</p>
            <p id="showcase-pool-feedback" class="operator-hint" role="status">
              {{ busy && dirty ? '正在同步图池…' : error && dirty ? '列表未应用，请修改上方提示的行' : poolFeedback || (pool.length ? `已录入 ${pool.length} 张谱面` : '列表自动同步，无需逐张切换 Slot') }}
            </p>
          </section>
        </section>

        <section v-show="setupTab === 'obs'" class="card setup-card" aria-labelledby="showcase-obs-config-heading">
          <div class="operator-section-head">
            <h3 id="showcase-obs-config-heading">OBS Showcase 场景与弹幕</h3>
            <span class="setup-badge">{{ obsConnected ? '已连接' : '待连接' }}</span>
          </div>
          <ObsSettings :obs="obs" showcase-only embedded />
        </section>
      </div>

      <aside class="card setup-summary" aria-label="Showcase 摘要">
        <div class="muted-sub">Showcase 摘要</div>
        <div class="summary-title">{{ snapshot?.stageLabel || '未设置 Stage' }}</div>
        <div class="muted-sub">{{ snapshot?.websitePool ? `来源：${snapshot.websitePool.edition.toUpperCase()} · ${snapshot.websitePool.name}` : '来源：本机 / 手工图池' }}</div>
        <div class="summary-pills">
          <span class="pill">图池 {{ pool.length }} 张</span>
          <span v-if="pool.length" class="pill" :class="missingCount ? 'ranking' : 'live'">回放 {{ readyReplayCount }}/{{ pool.length }}</span>
          <span v-if="replayCache?.total" class="pill fm">缓存 {{ replayCache.ready }}/{{ replayCache.total }}</span>
          <span class="pill" :class="obs.state?.showcase ? 'live' : 'muted-pill'">{{ obs.state?.showcase ? 'OBS 已配置' : 'OBS 待配置' }}</span>
        </div>
        <div class="showcase-preview-box">
          <ShowcaseCanvas :snapshot="snapshot" :source="source" preview />
        </div>
        <div v-if="setupAttention.length" class="setup-attention-box">
          <strong>开播前待处理</strong>
          <ul><li v-for="item in setupAttention" :key="item">{{ item }}</li></ul>
        </div>
        <button type="button" class="btn-primary full-width" @click="page = 'live'">进入演示现场 →</button>
      </aside>
    </div>

    <!-- 2. Main 2-Column Broadcast Desk -->
    <div v-else class="desk">
      <!-- Left Desk Main -->
      <div class="desk-main">
        <!-- Pinned Now Playing & Replay Playback Bar -->
        <section class="card live-bar" aria-label="当前谱面与回放播放控制">
          <div class="live-top">
            <div class="now-playing">
              <span class="mod-tag" :style="modColorStyle(currentMapDisplay?.mod || 'NM')">{{ currentMapDisplay?.label || '—' }}</span>
              <span class="np-title" :title="currentMapDisplay?.title || playbackStatus">{{ currentMapDisplay?.title || (currentMapDisplay?.beatmapId ? `谱面 #${currentMapDisplay.beatmapId}` : '等待客户端谱面') }}</span>
              <span v-if="currentMapDisplay?.difficulty" class="np-diff" :title="currentMapDisplay.difficulty">[{{ currentMapDisplay.difficulty }}]</span>
            </div>
            <div class="live-pills">
              <span class="pill" :class="gateBadge.cls">{{ gateBadge.label }}</span>
              <span v-if="replayCache?.total" class="pill fm">缓存 {{ replayCache.ready }}/{{ replayCache.total }}</span>
              <span v-if="pool.length" class="pill muted-pill">待播 {{ unshownCount }} 张</span>
            </div>
          </div>

          <div class="playback-deck">
            <div class="playback-primary">
              <button type="button" class="btn-play-next" :disabled="replayLocked || replays?.gate !== 'ready' || !replays?.nextSlot" @click="playReplay('play')">
                播放下一张<span v-if="nextSlotLabel" class="slot-chip">{{ nextSlotLabel }}</span>
              </button>
              <button type="button" :disabled="replayLocked || replays?.gate !== 'ready' || !replays?.playback.slotId" @click="playReplay('repeat')">重播本张</button>
            </div>
            <div v-if="snapshot?.websitePool" class="playback-secondary">
              <button type="button" class="btn-xs" :disabled="replayLocked || replays?.status === 'stale'" @click="replayCommand('refresh')">刷新回放</button>
              <button type="button" class="btn-xs" :disabled="replayLocked || replays?.status !== 'ready' || !replayCache || replayCache.running || replayCache.ready >= replayCache.total" @click="replayCommand('cache')">
                {{ replayCache?.running ? '正在缓存…' : '提前缓存回放' }}<template v-if="replayCache?.total"> ({{ replayCache.ready }}/{{ replayCache.total }})</template>
              </button>
            </div>
          </div>

          <div class="live-status-strip">
            <div class="live-status-left" role="status">
              <strong>{{ replayStatus || playbackStatus }}</strong>
              <span v-if="replays?.status === 'refreshing'">· 正在读取网站回放…</span>
              <span v-else-if="replayCache?.total">· 网站回放已缓存 {{ replayCache.ready }}/{{ replayCache.total }}<template v-if="replayCache.failed">（{{ replayCache.failed }} 份失败，可重试）</template></span>
            </div>
            <span class="muted-sub">支持将 .osr 拖到下方任意 Slot 行</span>
          </div>
        </section>

        <!-- Replay Queue & Mappool Workspace Card -->
        <section class="card workspace-card" aria-label="演示图池与回放清单">
          <template v-if="pool.length">
            <div class="ws-tabs">
              <div class="ws-tab-list" role="tablist" aria-label="回放清单筛选">
                <button type="button" role="tab" :aria-selected="queueTab === 'all'" :class="{ active: queueTab === 'all' }" @click="queueTab = 'all'">
                  全部图池 <span class="ws-tab-count">{{ pool.length }}</span>
                </button>
                <button type="button" role="tab" :aria-selected="queueTab === 'unshown'" :class="{ active: queueTab === 'unshown' }" @click="queueTab = 'unshown'">
                  待播 <span class="ws-tab-count">{{ unshownCount }}</span>
                </button>
                <button type="button" role="tab" :aria-selected="queueTab === 'missing'" :class="{ active: queueTab === 'missing' }" @click="queueTab = 'missing'">
                  缺回放 <span class="ws-tab-count">{{ missingCount }}</span>
                </button>
              </div>
              <div class="operator-inline">
                <button v-if="hasLocal" type="button" class="btn-xs" :disabled="replayLocked" @click="replayCommand('check-local')">检查本地文件</button>
                <button type="button" class="btn-xs" :disabled="replayLocked" @click="openLocal">＋ 添加本地谱面</button>
              </div>
            </div>

            <div class="ws-body">
              <div class="showcase-filter-bar">
                <div class="showcase-mod-filters" role="group" aria-label="按 Mod 筛选">
                  <button type="button" class="mod-chip" :class="{ active: modFilter === 'ALL' }" @click="modFilter = 'ALL'">全部 ({{ pool.length }})</button>
                  <button v-for="mod in availableMods" :key="mod" type="button" class="mod-chip" :class="{ active: modFilter === mod }" @click="modFilter = mod">
                    {{ mod }} ({{ pool.filter(m => m.mod === mod).length }})
                  </button>
                </div>
                <span class="muted-sub">显示 {{ filteredPool.length }} / {{ pool.length }} 张</span>
              </div>

              <ul ref="poolList" class="showcase-queue" aria-label="演示图池与回放">
                <li v-for="map in filteredPool" :key="map.id" class="showcase-slot-row"
                  :class="{
                    'is-current': connection === 'synced' && snapshot?.matchedId === map.id,
                    'is-next': replays?.nextSlot === map.id,
                    'is-shown': shownSet.has(map.id),
                    'is-missing': !rows.get(map.id)?.options.length,
                    'is-drop': dropSlot === map.id,
                  }"
                  :data-slot="map.id"
                  :data-current="connection === 'synced' && snapshot?.matchedId === map.id"
                  :data-drop="dropSlot === map.id"
                  :aria-current="connection === 'synced' && snapshot?.matchedId === map.id ? 'true' : undefined"
                  @dragover="dragReplay($event, map.id)" @dragleave="dropSlot = null" @drop.prevent="dropReplay($event, map.id)">
                  <b class="mod-tag" :style="modColorStyle(map.mod)">{{ map.label }}</b>
                  <div class="slot-meta">
                    <div class="slot-title-line" :title="`${map.title || `谱面 #${map.beatmapId}`} [${map.difficulty || `#${map.beatmapId}`}]`">
                      <strong class="slot-title">{{ map.title || `谱面 #${map.beatmapId}` }}</strong>
                      <small class="slot-diff">{{ map.difficulty || `#${map.beatmapId}` }}</small>
                    </div>
                    <div class="slot-badges">
                      <span v-if="map.checksum" class="mini-tag" :class="rows.get(map.id)?.localIssue === '' ? 'shown' : 'cached'">
                        {{ rows.get(map.id)?.localIssue === '' ? '本地 · 已就绪' : '本地谱面' }}
                      </span>
                      <span v-if="rows.get(map.id)?.localIssue" class="mini-tag cache-err local-issue">{{ rows.get(map.id)?.localIssue }}</span>
                      <span v-if="replays?.playback.slotId === map.id && ['loading', 'waiting', 'playing'].includes(replays.playback.phase)" class="mini-tag playing">
                        {{ replays.playback.phase === 'playing' ? '播出中' : '准备中' }}
                      </span>
                      <span v-if="replays?.nextSlot === map.id" class="mini-tag next">下一张</span>
                      <span v-if="shownSet.has(map.id)" class="mini-tag shown">已播</span>
                      <span v-if="rows.get(map.id)?.cached" class="mini-tag cached">已缓存</span>
                      <span v-else-if="rows.get(map.id)?.cacheError" class="mini-tag cache-err" :title="rows.get(map.id)?.cacheError">缓存失败</span>
                      <span v-if="!rows.get(map.id)?.options.length" class="mini-tag missing">待补充 .osr</span>
                    </div>
                  </div>
                  <div class="slot-replay-cell">
                    <select v-if="(rows.get(map.id)?.options.length || 0) > 1" :aria-label="`${map.label} 回放`" :disabled="replayLocked"
                      :value="rows.get(map.id)?.selectedId || ''"
                      @change="replayCommand('select', { slotId: map.id, replayId: ($event.target as HTMLSelectElement).value })">
                      <option disabled value="">选择回放</option>
                      <option v-for="replay in rows.get(map.id)?.options" :key="replay.id" :value="replay.id">{{ replayLabel(replay) }}</option>
                    </select>
                    <p v-else-if="rows.get(map.id)?.options[0]" class="slot-replay-single" :title="replayLabel(rows.get(map.id)!.options[0]!)">
                      {{ replayLabel(rows.get(map.id)!.options[0]!) }}
                    </p>
                    <p v-else class="slot-replay-empty">
                      {{ snapshot?.websitePool && replays?.status !== 'ready' ? '网站回放未读取' : '尚未上传 · 可拖入 .osr' }}
                    </p>
                  </div>
                  <div class="slot-actions">
                    <button v-if="replays?.nextSlot !== map.id && rows.get(map.id)?.selectedId" type="button" class="btn-xs" :disabled="replayLocked"
                      :aria-label="`将 ${map.label} 设为下一张`" @click="setNextSlot(map.id, map.label)">设为下一张</button>
                    <button type="button" class="btn-xs" :disabled="replayLocked" :aria-label="`为 ${map.label} 选择本地回放`" @click="chooseFile">选文件</button>
                    <input type="file" accept=".osr" hidden @change="inputReplay($event, map.id)">
                    <button v-if="map.checksum" type="button" class="btn-xs" :disabled="replayLocked" :aria-label="`移除 ${map.label}`"
                      @click="removeLocal(map.id)">移除</button>
                  </div>
                </li>
                <li v-if="!filteredPool.length" class="showcase-queue-empty">当前筛选条件下没有谱面。</li>
              </ul>
            </div>
          </template>

          <div v-else class="showcase-empty-workspace">
            <h3>尚未配置演示图池</h3>
            <p class="muted-text">从 OCLR 网站导入、复制控制台已加载图池，或手工粘贴每行「Slot 谱面ID」即可开始演示。</p>
            <div class="operator-inline">
              <button type="button" class="btn-primary" @click="openSetup('pool')">前往配置图池 →</button>
              <button type="button" :disabled="replayLocked" @click="openLocal">＋ 添加本地谱面</button>
              <button v-if="snapshot?.loadedPoolCount" type="button" :disabled="busy || connection !== 'synced'" @click="copyLoadedPool">
                复制控制台已加载图池（{{ snapshot.loadedPoolCount }} 张）
              </button>
            </div>
          </div>
        </section>
      </div>

      <!-- Right Sticky Broadcast Rail -->
      <aside class="desk-rail">
        <!-- Preview Card -->
        <section class="card rail-preview-card">
          <div class="rail-head">
            <span class="rail-title">{{ obsConnected && previewMode === 'obs' ? 'OBS 节目画面' : 'Showcase 画布预览' }}</span>
            <div class="rail-badges">
              <span class="pill" :class="connection === 'synced' ? 'live' : 'muted-pill'">
                {{ obsConnected && previewMode === 'obs' ? (obs.state?.program || '实时同步') : (snapshot?.sourceStatus === 'matched' ? snapshot.currentMap?.label : '实时画布') }}
              </span>
              <button type="button" class="btn-zoom" title="放大查看 16:9 Showcase 画面" @click="openZoomPreview">放大</button>
            </div>
          </div>

          <div class="program-media">
            <div v-if="obsConnected && previewMode === 'obs'" ref="programArea" class="operator-program-frame">
              <img v-if="programImage" :key="obs.state?.programRevision" :src="programImage" :alt="`OBS 节目场景 · ${obs.state?.program}`">
              <span v-else>{{ programMessage }}</span>
            </div>
            <div v-else class="showcase-preview-box">
              <ShowcaseCanvas :snapshot="snapshot" :source="source" preview />
            </div>
          </div>

          <div class="obs-status-row">
            <span v-if="obsConnected" class="obs-meta-inline">
              <span>{{ streamLabel }}</span> · <span>{{ recordLabel }}</span>
            </span>
            <span v-else class="muted-sub">{{ obs.state?.enabled ? obs.status : '本机实时画布预览' }}</span>
            <div v-if="obsConnected" class="preview-mode-switch" role="group" aria-label="预览来源">
              <button type="button" :class="{ active: previewMode === 'obs' }" @click="previewMode = 'obs'">OBS 节目</button>
              <button type="button" :class="{ active: previewMode === 'clean' }" @click="previewMode = 'clean'">画布预览</button>
            </div>
          </div>
          <p class="showcase-rail-status" :data-state="connection === 'synced' ? snapshot?.sourceStatus : 'connecting'" :title="playbackStatus" role="status">
            {{ playbackStatus }}
          </p>
        </section>

        <!-- Transition & Cover Control Card -->
        <section class="card showcase-transition-card" aria-label="回放过场与遮挡控制">
          <div class="rail-head showcase-tight-head">
            <span class="rail-title">回放过场与遮挡</span>
            <span class="pill" :class="gateBadge.cls">{{ gateBadge.label }}</span>
          </div>
          <p class="showcase-transition-note" role="status">{{ transitionStatus }}</p>
          <template v-if="!obsConnected">
            <button type="button" class="full-width" @click="openSetup('obs')">连接 OBS 并配置场景 →</button>
          </template>
          <template v-else-if="!obs.state?.showcase">
            <button type="button" class="btn-primary full-width" :disabled="!!obs.pending" @click="obs.act('create-showcase')">
              {{ obs.pending === 'create-showcase' ? '正在配置 OCLR · Showcase…' : '创建 OCLR · Showcase 场景' }}
            </button>
          </template>
          <template v-else>
            <button v-if="!transition?.configured || !transition.artwork || transition.error" type="button" class="btn-primary full-width"
              :disabled="!!obs.pending" @click="obs.act('setup-showcase-transition')">
              {{ transition?.error ? '重新设置过场' : transition?.configured ? '更新过场美术' : '启用自动过场' }}
            </button>
            <div v-if="transition?.configured && transition.active" class="showcase-gate-grid">
              <button type="button" :class="{ 'active-cover': transition.covered === true && transition.phase === 'covered' }"
                :disabled="!!obs.pending" @click="obs.act('cover-showcase')">立即遮挡</button>
              <button v-if="transition.covered !== false || transition.error" type="button"
                :class="{ 'active-manual': transition.phase === 'manual' }"
                :disabled="!!obs.pending" @click="obs.act('reveal-showcase')">确认安全，手动显示</button>
            </div>
          </template>
        </section>

        <!-- Quick Stage Card -->
        <section class="card showcase-stage-quick" aria-label="当前 Stage 快捷修改">
          <div class="rail-head showcase-tight-head">
            <span class="rail-title">当前 Stage</span>
            <span class="muted-sub">{{ snapshot?.websitePool ? `${snapshot.websitePool.edition.toUpperCase()} · 网站导入` : '本地图池' }}</span>
          </div>
          <div class="stage-inline-row">
            <input v-model="stageDraft" type="text" maxlength="80" :disabled="connection !== 'synced'"
              placeholder="顶部居中显示，留空隐藏" aria-label="当前 Stage" @input="editStage" @blur="syncStage">
            <button type="button" class="btn-xs" @click="openSetup('pool')">配置 →</button>
          </div>
          <span class="muted-sub" role="status">{{ stageFeedback || '停止输入后自动同步' }}</span>
        </section>
      </aside>
    </div>

    <dialog ref="removeDialog" class="operator-initialize-dialog" aria-labelledby="remove-heading">
      <form method="dialog">
        <h2 id="remove-heading">移除本地谱面 {{ removing }}</h2>
        <p>从播放列表移除该谱面并删除回放副本，原文件会保留。</p>
        <div class="operator-inline">
          <button autofocus>取消</button>
          <button :disabled="replayLocked" @click="replayCommand('remove-map', { slotId: removing })">确认移除</button>
        </div>
      </form>
    </dialog>

    <dialog ref="localDialog" class="operator-initialize-dialog showcase-local-dialog" aria-labelledby="local-heading">
      <form @submit.prevent="addLocal">
        <h2 id="local-heading">添加本地谱面</h2>
        <p>先将谱面安装到普通 osu!Stable。选择同一难度的谱面和回放，保存前会核对 MD5。</p>
        <div class="local-placement">
          <label>Slot<input v-model="localLabel" required maxlength="24" placeholder="例如 TB" autofocus></label>
          <label>播放位置<select v-model="localPosition" name="position">
            <option v-for="(map, index) in pool" :key="map.id" :value="index">在 {{ map.label }} 之前</option>
            <option :value="pool.length">列表末尾</option>
          </select></label>
        </div>
        <label>谱面文件 · .osu<input name="map" type="file" accept=".osu" required></label>
        <label>对应回放 · .osr<input name="replay" type="file" accept=".osr" required></label>
        <p v-if="replayError" class="local-error" role="alert">{{ replayError }}</p>
        <p v-else>{{ snapshot?.persistence === 'ready' ? '清单和回放副本仅保存在本机，重启后可以继续使用。' : '当前为临时会话，退出服务后清单不会保留。' }}</p>
        <div class="operator-inline">
          <button type="button" @click="localDialog?.close()">取消</button>
          <button type="submit" class="btn-primary" :disabled="replayLocked">{{ replayBusy ? '正在核对…' : '加入播放列表' }}</button>
        </div>
      </form>
    </dialog>

    <!-- Zoom Preview Dialog -->
    <dialog ref="zoomDialog" class="preview-zoom-dialog" aria-label="Showcase 画面放大预览" @close="zoomOpen = false">
      <div class="preview-zoom-head">
        <strong>{{ obsConnected && previewMode === 'obs' ? `OBS 节目画面 · ${obs.state?.program || 'OCLR · Showcase'}` : 'Showcase 16:9 播出画布预览' }}</strong>
        <button type="button" class="btn-xs" @click="closeZoomPreview">关闭</button>
      </div>
      <div class="preview-zoom-body">
        <div v-if="zoomOpen && obsConnected && previewMode === 'obs'" class="operator-program-frame">
          <img v-if="programImage" :key="obs.state?.programRevision" :src="programImage" :alt="`OBS 节目场景 · ${obs.state?.program}`">
          <span v-else>{{ programMessage }}</span>
        </div>
        <div v-else-if="zoomOpen" class="showcase-preview-box">
          <ShowcaseCanvas :snapshot="snapshot" :source="source" preview />
        </div>
      </div>
    </dialog>

    <!-- Floating Toast -->
    <div class="toast" :class="{ show: feedbackVisible && !!feedback }" role="status" aria-live="polite">{{ feedback }}</div>
  </main>
</template>
