<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { matchFormat } from '../matchFormat';
import { useSession, type LdcPlayerScore, type MapResult, type PoolEntry } from '../session';
import { exhibitionFormat, sceneLabels, normalizeScene, stages, type Scene, type Team } from '../model';
import { formatScoreMargin, resolveSceneDisplayCommand } from '../victoryDisplay';
import { inDesktopLauncher } from '../desktopHost';
import StreamingAccess from './StreamingAccess.vue';
import ObsSettings from './ObsSettings.vue';
import ObsRecording from './ObsRecording.vue';
import ControlSelect from './ControlSelect.vue';
import BpRuleEditor from './BpRuleEditor.vue';
import LdcS2Panel from './LdcS2Panel.vue';
import { describeBpRule } from '../bpRuleBuilder';
import { useObsProgram } from '../obsProgram';
import { useObsControl } from '../obsControl';
import { poolDisplay, poolWinner } from '../poolDisplay';
import { modColorStyle } from '../modColors';
import { useMotionReady } from '../motion';
import { consoleNowPlaying, liveBeatmap, liveRoom, liveTeamScores } from '../liveScores';
import { currentPoolEntry } from '../../src/playing-layout.js';
import { formatRosterInput, parseRosterInput } from '../rosterInput';
import { displayRoster, observedRoomPlayers } from '../rosterDisplay';
import { formatTeamScore } from '../scoreFormat';
import { scoreDifference } from '../scoreDifference';
import { applyConsoleAccent, clearConsoleAccent } from '../consoleAccent';
import '../control.css';

const { snapshot, connection, error, busy, command, presentationEpoch } = useSession();
const motionScope = computed(() => `${snapshot.value?.session.id}:${presentationEpoch.value}:${connection.value}`);
const motionReady = useMotionReady(motionScope);
const desktopMode = inDesktopLauncher;

const preview = ref<HTMLIFrameElement>();
const setupPreview = ref<HTMLIFrameElement>();
const zoomPreview = ref<HTMLIFrameElement>();
const zoomDialog = ref<HTMLDialogElement>();
const zoomOpen = ref(false);
let previewHeartbeat: ReturnType<typeof setInterval>;
const sharePreview = () => {
  for (const frame of [preview.value, setupPreview.value, zoomPreview.value]) {
    frame?.contentWindow?.postMessage({ type: 'oclr-session-preview', snapshot: snapshot.value, connection: connection.value }, location.origin);
  }
};
const previewReady = (event: MessageEvent) => {
  const frames = [preview.value?.contentWindow, setupPreview.value?.contentWindow, zoomPreview.value?.contentWindow];
  if (event.origin === location.origin && frames.includes(event.source as Window) && event.data?.type === 'oclr-preview-ready') {
    sharePreview();
  }
};
function openZoomPreview() {
  zoomOpen.value = true;
  void nextTick(() => {
    if (zoomDialog.value && !zoomDialog.value.open) zoomDialog.value.showModal();
    sharePreview();
  });
}
function closeZoomPreview() {
  zoomDialog.value?.close();
  zoomOpen.value = false;
}
watch([snapshot, connection], sharePreview, { flush: 'post' });

const s = computed(() => snapshot.value?.session);
const live = computed(() => snapshot.value?.live);
const catalog = computed(() => snapshot.value?.catalog);
const disabled = computed(() => busy.value || connection.value !== 'synced');
const setupRoom = computed(() => liveRoom(snapshot.value, connection.value));
const liveIpc = computed(() => setupRoom.value?.ipcState ?? null);
const liveMap = computed(() => liveBeatmap(snapshot.value, connection.value));
const roomScores = computed(() => liveTeamScores(snapshot.value, connection.value));

const entry = (id?: string | null) => s.value?.pool.find(e => e.id === id);
const currentMapEntry = computed<PoolEntry | null>(() => {
  const state = s.value;
  if (!state || state.warmup) return null;
  const matched = currentPoolEntry(state, liveMap.value?.id ?? null);
  return matched ? entry(matched.id) || null : null;
});
const nowPlaying = computed(() => {
  const recordedMap = !s.value?.warmup && s.value?.activePick ? entry(s.value.activePick.entryId) || null : null;
  return consoleNowPlaying(snapshot.value, connection.value, recordedMap);
});
const liveDisplayEntry = computed(() => currentMapEntry.value || (s.value?.activePick ? entry(s.value.activePick.entryId) || null : null));
const liveMod = computed(() => liveDisplayEntry.value?.mod || 'NM');
const liveLabel = computed(() => liveDisplayEntry.value?.label || nowPlaying.value?.slot || '—');
const liveTitle = computed(() => nowPlaying.value?.title || liveDisplayEntry.value?.title || '等待读取谱面');
const liveDifficulty = computed(() => nowPlaying.value?.difficulty || liveDisplayEntry.value?.difficulty || '');

const automaticTeamNames = computed(() => !!setupRoom.value);
const names = computed(() => ({ a: s.value?.match.teams.a.name || '左队', b: s.value?.match.teams.b.name || '右队' }));
const series = computed(() => s.value?.series || { a: 0, b: 0 });
const exhibition = computed(() => s.value?.match.exhibition);
const exhibitionProgress = computed(() => s.value?.exhibition);
const format = computed(() => matchFormat(s.value?.match));
const target = computed(() => {
  if (s.value?.match.custom) return format.value.target;
  if (exhibition.value) return exhibitionProgress.value?.limit ?? 99;
  return s.value?.match.stage === 'final' ? 7 : 6;
});
const drawAllowed = computed(() => exhibition.value?.tiedMapPolicy === 'count_as_draw');
const canIncrementSeries = (team: Team) => {
  const state = s.value;
  if (!state || target.value <= 0) return false;
  const opp = otherSide(team);
  const fixedCount = exhibition.value?.series?.type === 'fixed_maps' ? exhibition.value.series.count : null;
  if (fixedCount !== null) {
    const drawn = state.mapResults.filter(r => r.winner === null).length;
    return state.series.a + state.series.b + drawn < fixedCount;
  }
  const race = !exhibition.value || exhibition.value.series?.type === 'first_to';
  if (race && state.series[opp] >= target.value) return state.series[team] < Math.max(0, target.value - 1);
  return state.series[team] < target.value;
};

const stageSummary = computed(() => {
  if (s.value?.match.custom) {
    return `${format.value.label} · ${format.value.format} · ${format.value.target ? `先赢 ${format.value.target} 图` : '先赢目标待配置'}`;
  }
  const stage = s.value?.match.stage ?? 'group';
  if (stage === 'exhibition') return `表演赛 · ${exhibition.value?.roundName || ''} · ${exhibitionFormat(exhibition.value?.series)}`;
  const meta = stages[stage];
  return `${meta.label} · ${meta.format} · 先赢 ${meta.target} 图`;
});
const topFormatPill = computed(() => {
  const state = s.value;
  if (!state) return '直播控制台';
  if (state.warmup) return 'WARM-UP';
  if (tiebreakerScore.value) return 'TB 决胜';
  if (state.match.custom) return `${format.value.format} · ${state.match.mode}`;
  if (state.match.stage === 'exhibition') return `表演赛 · ${state.match.mode}`;
  return `${stages[state.match.stage].format} · ${state.match.mode}`;
});

const ldcConfig = computed(() => (s.value?.match.custom ? s.value.match.ldcS2 : undefined));
const ldcCalc = computed(() => (setupRoom.value?.competitionScore?.rule === 'ldc-s2-v3.1' ? setupRoom.value.competitionScore : null));
const ldcEnabled = computed(() => liveIpc.value === 3 || liveIpc.value === 4
  ? Boolean(ldcCalc.value)
  : Boolean(ldcConfig.value?.enabled));
async function setRefereeScore(player: LdcPlayerScore, event: Event | null) {
  const score = event ? Number(new FormData(event.target as HTMLFormElement).get('score')) : null;
  const ok = await command('ldc-referee-score', {
    runId: ldcCalc.value?.runId, osuId: player.osuId, side: player.side,
    clientScore: player.rawScore, mods: player.mods, score,
  });
  if (ok) showFeedback(score === null ? '已撤销本图补录' : '已按裁判原分重算本图，请手动记胜', 'success');
}
const ldcRoundMeta = computed(() => {
  const map = { r1: { label: 'Round 1', star: '6.4' }, r2: { label: 'Round 2', star: '6.6' }, finals: { label: 'Finals', star: '6.8' }, gf: { label: 'Grand Finals', star: '7.0' } } as const;
  return map[ldcConfig.value?.round || 'r1'] || map.r1;
});
const ldcPlayersOf = (side: 'left' | 'right') =>
  (ldcCalc.value?.players || [])
    .filter(p => p.side === side)
    .slice()
    .sort((a, b) => (a.ipcId ?? 99) - (b.ipcId ?? 99));
const fmtCommaNum = (value: number | null | undefined) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value).toLocaleString('en-US') : '—';
const ldcZoneLabel = (p: LdcPlayerScore) => {
  if (p.scoreStatus === 'unverified-mod') return 'Mod待核对';
  if (p.scoreStatus === 'unbound') return '未绑定';
  if (p.scoreStatus === 'duplicate-uid') return '重复UID';
  if (p.zone === 'capped') return '封顶';
  if (p.zone === 'dual-soft') return '双软线';
  if (p.zone === 'personal-soft') return '个人线';
  if (p.zone === 'tier-soft') return 'Tier线';
  return '常规';
};

const exEnabled = computed(() => {
  const state = s.value;
  if (!state) return false;
  if (state.match.custom) return !ldcEnabled.value && state.match.exEnabled === true && Number.parseInt(state.match.mode, 10) >= 2;
  return !exhibition.value;
});
const banCount = computed(() => {
  const state = s.value;
  if (!state) return 2;
  if (exhibition.value) return 0;
  return state.bans?.a?.length ?? (state.match.custom ? (state.match.banCount ?? 2) : 2);
});
const banSlots = computed(() => Array.from({ length: banCount.value }, (_, index) => index));
const fmEzMultiplier = computed(() => (s.value?.match.custom ? (s.value.match.fmEzMultiplier ?? 1) : 1.5));
const allowSameModBan = computed(() => (s.value?.match.custom ? s.value.match.allowSameModBan !== false : false));
const logoMode = computed(() => s.value?.match.logoMode || (s.value?.match.logoUpdatedAt ? 'image' : 'text'));
const logoUrl = computed(() => (s.value?.match.logoUpdatedAt ? `/api/custom-logo?v=${encodeURIComponent(s.value.match.logoUpdatedAt)}` : null));
const teamFlagUrl = (team: Team) => {
  const updatedAt = s.value?.match.teams[team]?.flagUpdatedAt;
  return updatedAt ? `/api/custom-flag/${team}?v=${encodeURIComponent(updatedAt)}` : null;
};
const teamInitial = (name: string) => Array.from((name || '').trim()).slice(0, 2).join('').toLocaleUpperCase() || '?';
const accentColor = computed(() => s.value?.match.accentColor || '#d9483b');
const showStreamChat = computed(() => (s.value?.match.custom ? s.value.match.showStreamChat === true : true));
const showVictoryRecap = computed(() => (s.value?.match.custom ? s.value.match.showVictoryRecap === true : false));
const ACCENT_PRESETS = [
  { hex: '#d9483b', label: '朱红（默认）' },
  { hex: '#c96442', label: '陶土' },
  { hex: '#1d4ed8', label: '钴蓝' },
  { hex: '#0f766e', label: '黛青' },
  { hex: '#b45309', label: '赭金' },
  { hex: '#be185d', label: '绯梅' },
  { hex: '#14161a', label: '纯墨' },
] as const;

const canShowWinner = (team: Team) => {
  const state = s.value;
  if (!state) return false;
  if (exhibitionProgress.value) return exhibitionProgress.value.winner === team;
  if (target.value <= 0) return false;
  const opp: Team = team === 'a' ? 'b' : 'a';
  return state.series[team] >= target.value && state.series[opp] < target.value;
};
const seriesLeader = computed<Team | null>(() => canShowWinner('a') ? 'a' : canShowWinner('b') ? 'b' : null);
const isSeriesComplete = computed(() => Boolean(seriesLeader.value || exhibitionProgress.value?.complete));
const tiebreakerScore = computed(() => {
  const state = s.value;
  if (!state || exhibition.value || target.value <= 1) return false;
  const deciding = target.value - 1;
  return state.series.a === deciding && state.series.b === deciding;
});

// Live score bar computation (square-root scale matching broadcast)
const liveScoreBar = computed(() => {
  const left = roomScores.value?.left;
  const right = roomScores.value?.right;
  const aStr = formatTeamScore(left);
  const bStr = formatTeamScore(right);
  const bar = scoreDifference(aStr, bStr);
  const pct = Math.min(50, Math.abs(bar.scale) * 50);
  const fillStyle = bar.delta && bar.delta > 0
    ? { right: '50%', width: `${pct}%`, background: 'linear-gradient(270deg, #ff4d6d, #ff8aa1)' }
    : bar.delta && bar.delta < 0
      ? { left: '50%', width: `${pct}%`, background: 'linear-gradient(90deg, #3d8bff, #80b8ff)' }
      : { width: '0%' };
  const diffText = bar.delta === null
    ? (setupRoom.value ? '等待实时队分' : '等待比赛房间')
    : bar.delta === 0
      ? '平分'
      : `${bar.delta > 0 ? '红领先' : '蓝领先'} ${formatScoreMargin({ a: left!, b: right! }) || ''}`;
  return { aStr, bStr, fillStyle, diffText };
});

const ipcPill = computed(() => {
  const ipc = liveIpc.value;
  if (ipc === 3) return { label: 'Playing 进行中', cls: 'live' };
  if (ipc === 4) return { label: 'Ranking 结算', cls: 'ranking' };
  if (ipc === 1 || ipc === 2) return { label: '大厅准备', cls: '' };
  if (live.value?.tosu.status === 'live') return { label: '等待进房', cls: '' };
  return { label: '空闲', cls: '' };
});

const isFmBoostActive = computed(() => {
  if (ldcEnabled.value) return false;
  const scoring = setupRoom.value?.competitionScore;
  if (scoring?.rule === 'fm-ez-v1') return true;
  if (scoring?.rule === 'ex-slots' && scoring.fm) return true;
  return liveMod.value === 'FM' && fmEzMultiplier.value > 1;
});
const activeFmMultiplier = computed(() => setupRoom.value?.competitionScore?.multiplier ?? fmEzMultiplier.value);

// Page, workspace tabs & diagnostics
const page = ref<'live' | 'setup'>('live');
const setupTab = ref<'match' | 'game' | 'obs'>('match');
const workTab = ref<'pool' | 'opening' | 'recap'>('pool');
const diagnostics = ref(false);
const titleBrand = computed(() => s.value?.match.custom ? s.value.match.title || '自定义赛事' : 'OCLR');
watch([page, diagnostics, titleBrand], ([p, d, brand]) => {
  document.title = p === 'setup' ? `${brand} · 比赛配置` : d ? `${brand} · 维护详情` : `${brand} · 直播员控制台`;
}, { immediate: true });

// OBS control & program preview
const obs = useObsControl();
const { area: programArea, connected: obsConnected, image: programImage, message: programMessage,
  streamLabel, recordLabel } = useObsProgram(obs);

// Pause picker, countdowns & display label
const pauseTimer = computed(() => s.value?.pauseTimer || null);
const pauseClockNow = ref(Date.now());
let pauseClockTimer: ReturnType<typeof setInterval> | undefined;
watch(() => pauseTimer.value?.endsAt, () => { pauseClockNow.value = Date.now(); });
const pauseRemainingSeconds = computed(() => {
  const timer = pauseTimer.value;
  if (!timer) return 0;
  return Math.ceil(Math.max(0, Math.min(timer.durationSeconds * 1000, timer.endsAt - pauseClockNow.value)) / 1000);
});
const pauseClockLabel = computed(() => `${String(Math.floor(pauseRemainingSeconds.value / 60)).padStart(2, '0')}:${String(pauseRemainingSeconds.value % 60).padStart(2, '0')}`);
const resumeAt = computed(() => s.value?.resumeAt || null);
const resumeRemainingSeconds = computed(() => resumeAt.value
  ? Math.ceil(Math.max(0, Math.min(10000, resumeAt.value - pauseClockNow.value)) / 1000)
  : 0);
watch(resumeAt, () => { pauseClockNow.value = Date.now(); });

const pauseAutoTimer = ref(true);
const pausePicker = ref<{ x: number; y: number } | null>(null);
const pauseDisplayLabel = computed(() => {
  const state = s.value;
  if (!state) return '暂停';
  if (state.pauseType === 'technical') return '技术暂停';
  if (state.pauseType === 'tactical') {
    return state.pauseTeam ? `${names.value[state.pauseTeam]} · 战术暂停` : '战术暂停';
  }
  return '普通暂停';
});

function togglePausePicker(event: MouseEvent) {
  event.stopPropagation();
  if (disabled.value || !s.value) return;
  if (s.value.paused) {
    void run('resume');
    return;
  }
  if (pausePicker.value) {
    pausePicker.value = null;
    return;
  }
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  cardPopover.value = null;
  pausePicker.value = {
    x: Math.max(10, Math.min(rect.right - 268, window.innerWidth - 280)),
    y: Math.max(10, Math.min(rect.bottom + 6, window.innerHeight - 280)),
  };
}

async function startPause(kind: 'normal' | 'technical' | 'tactical', team: Team | null = null) {
  pausePicker.value = null;
  const ok = await run('pause', { kind, team: kind === 'tactical' ? team : null });
  if (ok && kind === 'tactical' && pauseAutoTimer.value) {
    await run('pause-timer', { seconds: 180 });
  }
}

async function changePauseKind(kind: 'normal' | 'technical' | 'tactical', team: Team | null = null) {
  await run('pause', { kind, team: kind === 'tactical' ? team : null });
}

// Mappool brush & context popover
type BrushState = { kind: 'ban' | 'pick'; team: Team } | { kind: 'clear'; team: null };
const brush = ref<BrushState>({ kind: 'pick', team: 'a' });
const cardPopover = ref<{ entryId: string; x: number; y: number } | null>(null);
const popoverEntry = computed(() => cardPopover.value ? entry(cardPopover.value.entryId) || null : null);

const recommendedAction = computed(() => {
  const state = s.value;
  if (!state || state.paused || state.warmup || tiebreakerScore.value || isSeriesComplete.value) return null;
  return state.bpCursor?.current ?? null;
});

// Auto-sync paint brush whenever backend BP cursor advances
let lastCursorSignature = '';
watch(recommendedAction, cur => {
  const sig = cur ? `${cur.kind}:${cur.team}:${cur.slot ?? ''}` : '';
  if (sig !== lastCursorSignature) {
    lastCursorSignature = sig;
    if (cur) brush.value = { kind: cur.kind, team: cur.team };
  }
}, { immediate: true });

watch([exhibition, banCount], ([isEx, count]) => {
  if ((isEx || count === 0) && brush.value.kind === 'ban') {
    brush.value = { kind: 'pick', team: brush.value.team };
  }
}, { immediate: true });

function setBrush(kind: 'ban' | 'pick' | 'clear', team: Team | null) {
  brush.value = kind === 'clear' ? { kind: 'clear', team: null } : { kind, team: team! };
}

const isBrush = (kind: 'ban' | 'pick' | 'clear', team: Team | null) =>
  brush.value.kind === kind && brush.value.team === team;

const isRecommended = (kind: 'ban' | 'pick', team: Team) =>
  recommendedAction.value?.kind === kind && recommendedAction.value?.team === team;

async function flipRecommendedPick() {
  const state = s.value;
  const cursor = state?.bpCursor;
  if (!state || !cursor || cursor.current?.kind !== 'pick' || disabled.value) return;
  const fromTeam = cursor.current.team;
  const nextTeam: Team = fromTeam === 'a' ? 'b' : 'a';
  const nextCurrent = { ...cursor.current, team: nextTeam };
  const nextQueue = cursor.queue.map(item => ({ ...item }));
  if (nextQueue.length > 0 && nextQueue[0]!.kind === 'pick' && nextQueue[0]!.team === nextTeam) {
    nextQueue[0] = { ...nextQueue[0]!, team: fromTeam };
  }
  const payload: Record<string, unknown> = {
    mode: cursor.mode,
    current: nextCurrent,
    queue: nextQueue,
  };
  if (cursor.mode === 'rule' && cursor.repeatTeam) {
    payload.repeatTeam = fromTeam;
  }
  await run('set-bp-cursor', payload);
}

const baseModOrder = ['NM', 'HD', 'HR', 'DT', 'EZ', 'HT', 'FL', 'FM', 'CA'] as const;
const poolGroups = computed(() => {
  const pool = s.value?.pool || [];
  const known = baseModOrder.filter(mod => pool.some(e => e.mod === mod));
  const extra = [...new Set(pool.map(e => e.mod))]
    .filter(mod => mod !== 'TB' && !(baseModOrder as readonly string[]).includes(mod))
    .sort((a, b) => a.localeCompare(b));
  const order = [...known, ...extra, ...(pool.some(e => e.mod === 'TB') ? ['TB'] : [])];
  return order.map(mod => ({
    mod,
    entries: pool.filter(e => e.mod === mod),
  }));
});

function cardStatus(entryId: string) {
  const state = s.value;
  if (!state) return { kind: 'open' as const, team: null as Team | null, chip: '', exTeam: null as Team | null };
  const mark = poolDisplay(state, entryId);
  if (mark.status === 'banned') {
    return { kind: 'banned' as const, team: mark.team, chip: '', exTeam: null };
  }
  const winner = poolWinner(state, entryId);
  const res = state.activePick?.entryId === entryId
    ? null
    : [...state.mapResults].reverse().find(r => r.entryId === entryId) || null;
  if (res) {
    const label = winner === 'a' ? '红胜' : winner === 'b' ? '蓝胜' : '平局';
    return {
      kind: 'won' as const,
      team: winner,
      chip: `${label}${res.exTeam ? '·EX' : ''}`,
      exTeam: res.exTeam,
    };
  }
  if (mark.status === 'picked' && mark.team) {
    return { kind: 'picked' as const, team: mark.team, chip: `${mark.team === 'a' ? '红' : '蓝'} Pick`, exTeam: null };
  }
  return { kind: 'open' as const, team: null, chip: '', exTeam: null };
}

function isRoomOrActiveCard(m: PoolEntry) {
  return currentMapEntry.value?.id === m.id || s.value?.activePick?.entryId === m.id;
}

async function clearCardCompletely(entryId: string, confirmed = false) {
  const state = s.value;
  if (!state || disabled.value) return;
  const hasMark = (['a', 'b'] as const).some(t => state.bans[t].includes(entryId)) ||
    Object.hasOwn(state.picks, entryId) ||
    state.activePick?.entryId === entryId;
  const result = [...state.mapResults].reverse().find(r => r.entryId === entryId);
  if (result && !confirmed) {
    requestConfirmation('清除全部状态', `将清除「${resultSummaryLabel(result)}」的禁选和战报，退回已计入的比分${exEnabled.value ? '和 EX' : ''}。`,
      () => clearCardCompletely(entryId, true));
    return;
  }
  if (hasMark) {
    const ok = await run('apply-pool-action', { entryId, action: 'clear' });
    if (!ok) return;
  }
  if (result) {
    await run('delete-map-result', { id: result.id });
  }
  if (!hasMark && !result) {
    showFeedback('该图当前无状态可清除');
  }
}

async function clickPoolCard(m: PoolEntry) {
  if (disabled.value || !s.value) return;
  cardPopover.value = null;
  if (brush.value.kind === 'clear') {
    await clearCardCompletely(m.id);
    return;
  }
  if (m.mod === 'TB') {
    showFeedback(exEnabled.value
      ? 'TB 决胜图禁 Ban / 禁 EX；达到决胜分后在房间载入 TB 开打即可，或右键/点「···」手动记胜。'
      : 'TB 决胜图不可 Ban；达到决胜分后在房间载入 TB 开打即可，或右键/点「···」手动记胜。');
    return;
  }
  const { kind, team } = brush.value;
  const slot = kind === 'ban' && recommendedAction.value?.kind === 'ban' && recommendedAction.value.team === team
    ? recommendedAction.value.slot
    : undefined;
  const payload: Record<string, unknown> = { entryId: m.id, action: kind, team };
  if (slot === 0 || slot === 1) payload.slot = slot;
  await run('apply-pool-action', payload);
}

function openCardMenu(event: MouseEvent, entryId: string) {
  event.preventDefault();
  event.stopPropagation();
  pausePicker.value = null;
  cardPopover.value = {
    entryId,
    x: Math.max(10, Math.min(event.clientX + 6, window.innerWidth - 235)),
    y: Math.max(10, Math.min(event.clientY + 6, window.innerHeight - 260)),
  };
}

async function popoverPoolAction(entryId: string, action: 'ban' | 'pick', team: Team) {
  cardPopover.value = null;
  brush.value = { kind: action, team };
  await run('apply-pool-action', { entryId, action, team });
}

async function toggleBanSlot(team: Team, slot: number) {
  const state = s.value;
  if (!state || disabled.value) return;
  if (state.bans[team][slot]) {
    await run('set-ban-slot', { team, slot, entryId: null, empty: false });
  } else {
    await run('set-ban-slot', { team, slot, entryId: null, empty: !state.emptyBans[team][slot] });
  }
}

// Quick record win (from live bar or card popover)
function quickRecordWin(winner: Team | null, explicitEntryId?: string) {
  if (disabled.value || !s.value) return;
  cardPopover.value = null;
  const chosen = explicitEntryId ? entry(explicitEntryId) || null : liveDisplayEntry.value;
  if (liveIpc.value === 3) {
    const result = winner ? `${names.value[winner]} 获胜` : '平局';
    requestConfirmation('提前记录赛果', `当前房间仍在 Playing 进行中，确定提前记录「${chosen?.label || liveLabel.value}」${result}吗？`,
      () => recordWin(winner, chosen));
    return;
  }
  return recordWin(winner, chosen);
}

async function recordWin(winner: Team | null, chosen: PoolEntry | null) {
  const scores = roomScores.value;
  const completeLiveScores = scores &&
    Number.isSafeInteger(scores.left) && scores.left! >= 0 &&
    Number.isSafeInteger(scores.right) && scores.right! >= 0 &&
    (!chosen || liveMap.value?.id === chosen.beatmapId)
    ? { a: scores.left!, b: scores.right! }
    : null;
  const payload: Record<string, unknown> = {
    winner,
    finalScore: completeLiveScores,
  };
  if (ldcCalc.value && (!chosen || liveMap.value?.id === chosen.beatmapId)) {
    payload.scoreCalculation = ldcCalc.value;
  }
  if (chosen) {
    payload.entryId = chosen.id;
  } else if (liveMap.value) {
    payload.beatmapId = liveMap.value.id;
    payload.label = '图池外';
    payload.title = liveMap.value.title?.trim() || `谱面 ${liveMap.value.id}`;
    payload.pickedBy = null;
  } else {
    payload.label = '手动单图';
    payload.title = '';
    payload.pickedBy = null;
  }
  await run('record-map-result', payload);
}

// Series stepper & EX
function stepSeries(team: Team, delta: number) {
  if (!s.value || disabled.value) return;
  void run('set-series', { team, delta });
}

const exIsTb = computed(() => liveDisplayEntry.value?.mod === 'TB');
const exUnavailable = (team: Team) => s.value?.ex.team !== team && (exIsTb.value || (s.value?.ex.remaining[team] ?? 0) <= 0);
function setExTeam(team: Team | null) {
  if (!s.value || disabled.value || team === s.value.ex.team) return;
  if (team && exUnavailable(team)) {
    showFeedback(exIsTb.value ? 'TB 决胜图禁开 EX' : '该队 EX 剩余次数为 0');
    return;
  }
  void run('set-ex', { team });
}
function adjustExCount(team: Team, delta: number) {
  if (!s.value || disabled.value) return;
  const nextCount = Math.max(0, Math.min(2, s.value.ex.remaining[team] + delta));
  if (nextCount === s.value.ex.remaining[team]) return;
  void run('set-ex', { remaining: { ...s.value.ex.remaining, [team]: nextCount } });
}

// Opening / Roll roster presence counts
const observedPlayers = computed(() => observedRoomPlayers(snapshot.value, connection.value));
const teamPresence = (team: Team) => {
  const saved = s.value?.match.teams[team].roster ?? [];
  const list = displayRoster(team, saved, observedPlayers.value);
  return { inRoom: list.filter(p => p.present).length, total: list.length };
};
const rosterSummaryText = (team: Team) => {
  const label = team === 'a' ? '左' : '右';
  const saved = (s.value?.match.teams[team].roster ?? []).length;
  if (saved > 0) return `${label} ${saved} 人`;
  const room = teamPresence(team).inRoom;
  return room > 0 ? `${label}未录入（房间 ${room} 人）` : `${label}未录入`;
};
const lastUndoHint = computed(() => {
  const state = s.value;
  if (!state?.canUndo) return '暂无可撤销的上一步操作';
  const last = [...state.history].reverse().find(h => h.source !== 'tosu' || h.message)?.message;
  return last ? `撤销上一步：${last}` : '撤销上一步操作';
});
const hasSeriesManualDiff = computed(() => {
  const state = s.value;
  if (!state) return false;
  const countedA = state.mapResults.filter(r => r.counted && r.winner === 'a').length;
  const countedB = state.mapResults.filter(r => r.counted && r.winner === 'b').length;
  return state.series.a !== countedA || state.series.b !== countedB;
});
const recapBadge = (r: { entryId: string | null; mod: string | null; label: string; title: string }) => {
  if (!r.entryId && r.label && r.title && r.label === r.title) return r.mod || '图池外';
  return r.label || r.mod || '单图';
};
const resultSummaryLabel = (r: { label: string; title: string }) => {
  if (r.label && r.title && r.label !== r.title) return `${r.label} · ${r.title}`;
  return r.title || r.label || '单图';
};

// Scene switcher & Winner auto-commit
const scenes = [
  ['waiting', '等待', 1],
  ['roll', 'Roll', 2],
  ['mappool', '图池', 3],
  ['playing', 'Playing', 4],
  ['victory', 'Winner', 5],
] as const;

const playingNow = computed(() => liveIpc.value === 3 || Boolean(s.value?.activePick?.started));
const winnerSwitchContext = computed(() => {
  const state = s.value;
  if (!state) return null;
  return {
    warmup: !!state.warmup,
    paused: !!state.paused,
    winnerConfirmed: !!state.winnerConfirmed,
    winner: state.winner ?? null,
    winnerForced: !!state.winnerForced,
    playingNow: playingNow.value,
    canShowWinnerA: canShowWinner('a'),
    canShowWinnerB: canShowWinner('b'),
    canShowDraw: !!exhibitionProgress.value?.draw,
  };
});
const winnerSwitchCommand = computed(() => resolveSceneDisplayCommand('victory', winnerSwitchContext.value));
const winnerSceneReady = computed(() => winnerSwitchCommand.value.type === 'winner');
const winnerSceneTitle = computed(() => {
  const cmd = winnerSwitchCommand.value;
  if (cmd.type !== 'winner') return undefined;
  return cmd.payload.team ? `直接确认并展示 ${names.value[cmd.payload.team]} Winner` : '直接确认并展示表演赛平局';
});
const display = (scene: string) => {
  const cmd = resolveSceneDisplayCommand(scene, winnerSwitchContext.value);
  return run(cmd.type, cmd.payload);
};

// Alert banner (dismissible non-blocking notifications)
const dismissedNote = ref('');
const alertBanner = computed(() => {
  if (error.value || localError.value) {
    return { tone: 'danger', text: localError.value || error.value, dismissible: true };
  }
  if (connection.value !== 'synced') {
    return { tone: 'warn', text: '控制台正在重连本机服务，恢复后自动同步最新比赛记录。', dismissible: false };
  }
  const note = live.value?.note || '';
  if (note && note.includes('已自动撤回') && note !== dismissedNote.value) {
    return { tone: 'warn', text: note, dismissible: true };
  }
  if (winnerSceneReady.value) {
    const label = seriesLeader.value ? `${names.value[seriesLeader.value]} 领先` : '表演赛平局';
    return { tone: 'gold', text: `系列比分已达终局（${series.value.a} : ${series.value.b}，${label}），点击右侧「Winner」或按 Alt+5 立即确认展示！`, dismissible: false };
  }
  return null;
});
function dismissAlert() {
  error.value = '';
  localError.value = '';
  if (live.value?.note) dismissedNote.value = live.value.note;
}

// Status dots in topbar
const tosuDotClass = computed(() => {
  if (live.value?.tosu.status === 'live' && setupRoom.value) return 'good';
  if (live.value?.tosu.status === 'live' || live.value?.tosu.status === 'connecting') return 'warn';
  return 'danger';
});
const obsDotClass = computed(() => obsConnected.value ? 'good' : 'warn');
const enabledFollows = computed(() => [s.value?.auto.bp, s.value?.auto.scenes, s.value?.auto.results].filter(Boolean).length);

const latestResult = computed(() => s.value?.mapResults.at(-1) ?? null);
const otherSide = (team: Team): Team => team === 'a' ? 'b' : 'a';

// Forms & debounced settings sync (Match setup & Roll)
const form = reactive({ title: '', a: '', b: '', rosterA: '', rosterB: '', pool: '', mode: '4v4', source: '4x3', stageName: '', bestOf: '', bpRule: '', fmEzMultiplier: '1' });
const logoBusy = ref(false);
const logoMessage = ref('');
const logoInput = ref<HTMLInputElement>();
const flagBusy = reactive<Record<Team, boolean>>({ a: false, b: false });
const flagMessage = reactive<Record<Team, string>>({ a: '', b: '' });
const flagInputA = ref<HTMLInputElement>();
const flagInputB = ref<HTMLInputElement>();

interface CustomBundleTeam {
  id: string;
  name: string;
  roster: Array<{ name: string; osuId: number | null; tier?: number }>;
  hasFlag: boolean;
  flagUrl: string | null;
}
interface CustomBundlePool {
  id: string;
  name: string;
  stageName: string;
  bestOf: number | null;
  mapCount: number;
  entries?: PoolEntry[];
}
interface CustomBundleMatch {
  id: string;
  label: string;
  stageName?: string;
  bestOf?: number | null;
  poolId: string | null;
  teamAId: string | null;
  teamBId: string | null;
}
interface CustomBundleView {
  format: string;
  importedAt: string;
  tournament: { title?: string; hasLogo?: boolean; logoUrl?: string | null };
  teams: CustomBundleTeam[];
  pools: CustomBundlePool[];
  matches: CustomBundleMatch[];
}

const bundle = ref<CustomBundleView | null>(null);
const bundleLoaded = ref(false);
const bundleBusy = ref(false);
const bundleError = ref('');
const bundleSelection = reactive({
  matchId: '',
  poolId: '',
  leftTeamId: '',
  rightTeamId: '',
  stageName: '',
  bestOf: '',
});

const selectedBundleTeam = (id: string) => bundle.value?.teams.find(team => team.id === id) || null;
const canApplyBundle = computed(() => {
  if (!bundle.value || bundleBusy.value) return false;
  if (bundleSelection.leftTeamId && bundleSelection.leftTeamId === bundleSelection.rightTeamId) return false;
  return Boolean(bundleSelection.leftTeamId || bundleSelection.rightTeamId || bundleSelection.poolId);
});

function syncBundleSelectionFromMatch(matchId: string) {
  bundleError.value = '';
  if (!bundle.value) return;
  const match = bundle.value.matches.find(item => item.id === matchId);
  if (!match) return;
  const pool = match.poolId ? bundle.value.pools.find(item => item.id === match.poolId) : null;
  bundleSelection.poolId = match.poolId || '';
  bundleSelection.leftTeamId = match.teamAId || '';
  bundleSelection.rightTeamId = match.teamBId || '';
  bundleSelection.stageName = match.stageName ?? pool?.stageName ?? '';
  const bo = match.bestOf ?? pool?.bestOf ?? null;
  bundleSelection.bestOf = bo == null ? '' : String(bo);
}

function onBundleMatchChange(value: string | number) {
  const matchId = String(value);
  bundleSelection.matchId = matchId;
  if (matchId) syncBundleSelectionFromMatch(matchId);
}

function onBundlePoolChange(value: string | number) {
  const poolId = String(value);
  bundleSelection.poolId = poolId;
  bundleError.value = '';
  const pool = bundle.value?.pools.find(item => item.id === poolId);
  if (!pool) return;
  if (pool.stageName) bundleSelection.stageName = pool.stageName;
  if (pool.bestOf != null) bundleSelection.bestOf = String(pool.bestOf);
}

function swapBundleTeams() {
  const prevLeft = bundleSelection.leftTeamId;
  bundleSelection.leftTeamId = bundleSelection.rightTeamId;
  bundleSelection.rightTeamId = prevLeft;
  bundleError.value = '';
}

function hydrateBundleView(next: CustomBundleView | null) {
  bundle.value = next;
  bundleError.value = '';
  if (!next) {
    Object.assign(bundleSelection, { matchId: '', poolId: '', leftTeamId: '', rightTeamId: '', stageName: '', bestOf: '' });
    return;
  }
  const hasMatch = bundleSelection.matchId && next.matches.some(item => item.id === bundleSelection.matchId);
  if (!hasMatch) {
    if (next.matches.length > 0) {
      bundleSelection.matchId = next.matches[0]!.id;
      syncBundleSelectionFromMatch(bundleSelection.matchId);
    } else {
      bundleSelection.matchId = '';
      bundleSelection.poolId = next.pools[0]?.id || '';
      bundleSelection.leftTeamId = next.teams[0]?.id || '';
      bundleSelection.rightTeamId = next.teams[1]?.id || '';
      bundleSelection.stageName = next.pools[0]?.stageName || '';
      bundleSelection.bestOf = next.pools[0]?.bestOf != null ? String(next.pools[0].bestOf) : '';
    }
  }
}

async function fetchCustomBundle() {
  if (!s.value?.match.custom) return;
  try {
    const response = await fetch('/api/custom-match/bundle');
    if (!response.ok) return;
    const body = await response.json().catch(() => null);
    hydrateBundleView(body?.bundle || null);
    bundleLoaded.value = true;
  } catch {
    // Keep silent if offline; user can still import manually.
  }
}

async function applyBundleSelection(reset: boolean) {
  if (!canApplyBundle.value) return;
  bundleError.value = '';
  const rawBo = bundleSelection.bestOf.trim();
  let bestOf: number | null | undefined;
  if (rawBo !== '') {
    const parsedBo = Number(rawBo);
    if (!Number.isInteger(parsedBo) || parsedBo < 1 || parsedBo > 31 || parsedBo % 2 === 0) {
      bundleError.value = 'BO 须为 1–31 的奇数，或留空';
      return;
    }
    bestOf = parsedBo;
  }
  bundleBusy.value = true;
  try {
    const response = await fetch('/api/custom-match/bundle/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        matchId: bundleSelection.matchId || undefined,
        poolId: bundleSelection.poolId || undefined,
        leftTeamId: bundleSelection.leftTeamId || undefined,
        rightTeamId: bundleSelection.rightTeamId || undefined,
        stageName: bundleSelection.stageName,
        ...(bestOf !== undefined ? { bestOf } : {}),
        reset,
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error?.message || '切场失败');
    const leftName = selectedBundleTeam(bundleSelection.leftTeamId)?.name || s.value?.match.teams.a.name || '';
    const rightName = selectedBundleTeam(bundleSelection.rightTeamId)?.name || s.value?.match.teams.b.name || '';
    showFeedback(reset ? `已存档并切换新场：${leftName} vs ${rightName}` : `已应用场次：${leftName} vs ${rightName}`);
  } catch (err) {
    bundleError.value = err instanceof Error ? err.message : '切场失败，请重试';
  } finally {
    bundleBusy.value = false;
  }
}

async function clearCustomBundle() {
  if (bundleBusy.value) return;
  bundleBusy.value = true;
  bundleError.value = '';
  try {
    const response = await fetch('/api/custom-match/bundle', { method: 'DELETE' });
    if (!response.ok) throw new Error('清除失败');
    hydrateBundleView(null);
    showFeedback('已清除赛事资料包');
  } catch (err) {
    bundleError.value = err instanceof Error ? err.message : '清除失败';
  } finally {
    bundleBusy.value = false;
  }
}

function exportBundleJson(includeAssets = true) {
  window.location.href = includeAssets ? '/api/custom-match/bundle?download=1' : '/api/custom-match/bundle?download=1&includeAssets=0';
}

function downloadBundleTemplate() {
  window.location.href = '/api/custom-match/bundle?template=1';
}

const bundlePoolEditorOpen = ref(false);
const bundlePoolForm = reactive({
  targetId: '',
  name: '',
  stageName: '',
  bestOf: '',
  entriesText: '',
});

function loadBundlePoolForm(value: string | number) {
  const id = String(value);
  bundlePoolForm.targetId = id;
  bundleError.value = '';
  if (!id) {
    bundlePoolForm.name = '';
    bundlePoolForm.stageName = '';
    bundlePoolForm.bestOf = '';
    bundlePoolForm.entriesText = '';
    return;
  }
  const pool = bundle.value?.pools.find(item => item.id === id);
  if (!pool) return;
  bundlePoolForm.name = pool.name;
  bundlePoolForm.stageName = pool.stageName || '';
  bundlePoolForm.bestOf = pool.bestOf == null ? '' : String(pool.bestOf);
  bundlePoolForm.entriesText = (pool.entries || [])
    .map(entry => `${entry.label} ${entry.beatmapId}${entry.title ? ` ${entry.title}` : ''}`)
    .join('\n');
}

function toggleBundlePoolEditor() {
  bundlePoolEditorOpen.value = !bundlePoolEditorOpen.value;
  if (bundlePoolEditorOpen.value) loadBundlePoolForm('');
}

async function saveBundlePool() {
  if (bundleBusy.value) return;
  bundleError.value = '';
  const name = bundlePoolForm.name.trim();
  if (!name) {
    bundleError.value = '请填写图池名称（如 瑞士轮2 / 淘汰赛）';
    return;
  }
  const rawBo = bundlePoolForm.bestOf.trim();
  let bestOf: number | null | undefined;
  if (rawBo !== '') {
    const parsedBo = Number(rawBo);
    if (!Number.isInteger(parsedBo) || parsedBo < 1 || parsedBo > 31 || parsedBo % 2 === 0) {
      bundleError.value = 'BO 须为 1–31 的奇数，或留空';
      return;
    }
    bestOf = parsedBo;
  }
  if (!bundlePoolForm.entriesText.trim()) {
    bundleError.value = '请填写至少一张谱面（每行「标签 谱面ID 标题」）';
    return;
  }
  bundleBusy.value = true;
  try {
    const response = await fetch('/api/custom-match/bundle/pool', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(bundlePoolForm.targetId ? { id: bundlePoolForm.targetId } : {}),
        name,
        stageName: bundlePoolForm.stageName.trim(),
        ...(bestOf !== undefined ? { bestOf } : {}),
        entries: bundlePoolForm.entriesText,
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error?.message || '保存图池失败');
    if (body?.bundle) hydrateBundleView(body.bundle);
    if (body?.pool?.id) {
      onBundlePoolChange(body.pool.id);
    }
    bundlePoolEditorOpen.value = false;
    showFeedback(bundlePoolForm.targetId ? `已更新资料包图池：${name}` : `已添加图池到资料包：${name}`);
  } catch (err) {
    bundleError.value = err instanceof Error ? err.message : '保存图池失败，请重试';
  } finally {
    bundleBusy.value = false;
  }
}

const jsonImportInput = ref<HTMLInputElement>();
const jsonPasteOpen = ref(false);
const jsonPasteText = ref('');
const jsonImportReset = ref(false);
const jsonImportMerge = ref(true);
const jsonImportBusy = ref(false);
const jsonImportStatus = ref('');
const jsonImportError = ref('');
const jsonImportWarnings = ref<string[]>([]);
const customImportEndpoint = computed(() => `${location.origin}/api/custom-match/import`);

async function uploadTeamFlag(team: Team, event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || flagBusy[team]) return;
  if (file.size > 2 * 1024 * 1024) {
    flagMessage[team] = '队旗图片不能超过 2 MiB';
    return;
  }
  flagBusy[team] = true;
  flagMessage[team] = '';
  try {
    const response = await fetch(`/api/custom-flag/${team}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: await file.arrayBuffer(),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error?.message || '上传失败，请检查图片格式');
    showFeedback(`${team === 'a' ? '左队' : '右队'}队旗已更新`);
  } catch (err) {
    flagMessage[team] = err instanceof Error ? err.message : '上传失败，请重试';
  } finally {
    flagBusy[team] = false;
  }
}

async function deleteTeamFlag(team: Team) {
  if (flagBusy[team]) return;
  flagBusy[team] = true;
  flagMessage[team] = '';
  try {
    const response = await fetch(`/api/custom-flag/${team}`, { method: 'DELETE' });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error?.message || '移除失败');
    showFeedback(`已移除${team === 'a' ? '左队' : '右队'}队旗`);
  } catch (err) {
    flagMessage[team] = err instanceof Error ? err.message : '移除失败，请重试';
  } finally {
    flagBusy[team] = false;
  }
}

async function submitCustomJson(rawText: string) {
  if (jsonImportBusy.value) return;
  const trimmed = rawText.trim();
  if (!trimmed) {
    jsonImportError.value = '请先选择文件或粘贴 JSON 内容';
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    jsonImportError.value = 'JSON 格式无效，请检查括号与逗号语法';
    return;
  }
  jsonImportBusy.value = true;
  jsonImportError.value = '';
  jsonImportStatus.value = '';
  jsonImportWarnings.value = [];
  try {
    const response = await fetch('/api/custom-match/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: parsed, reset: jsonImportReset.value, merge: jsonImportMerge.value }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error?.message || '导入失败，请核对 JSON 内容');
    const warnings = Array.isArray(body?.warnings) ? body.warnings.filter((w: unknown): w is string => typeof w === 'string') : [];
    jsonImportWarnings.value = warnings;
    if (body?.kind === 'bundle') {
      hydrateBundleView(body.bundle || null);
      const countTeams = body?.bundle?.teams?.length ?? 0;
      const countPools = body?.bundle?.pools?.length ?? 0;
      const countMatches = body?.bundle?.matches?.length ?? 0;
      const cachedFlags = Number(body?.cachedFlags || 0);
      const flagSuffix = cachedFlags > 0 ? `，已缓存 ${cachedFlags} 面队旗` : '';
      const verb = body?.merged ? '已增量合并赛事资料包' : '已导入赛事资料包';
      jsonImportStatus.value = `${verb}（${countTeams} 队 · ${countPools} 图池 · ${countMatches} 场次${flagSuffix}），可在上方直接选场切换`;
    } else {
      const assets: string[] = [];
      if (body?.importedAssets?.logo === 'updated') assets.push('赛事 Logo');
      if (body?.importedAssets?.flagA === 'updated') assets.push('左队旗帜');
      if (body?.importedAssets?.flagB === 'updated') assets.push('右队旗帜');
      const suffix = assets.length ? `（已同步：${assets.join('、')}）` : '';
      jsonImportStatus.value = `${jsonImportReset.value ? '已存档初始化并导入' : '已导入'}比赛配置${suffix}`;
    }
    showFeedback(jsonImportStatus.value);
    jsonPasteText.value = '';
    jsonPasteOpen.value = false;
  } catch (err) {
    jsonImportError.value = err instanceof Error ? err.message : '导入失败，请重试';
  } finally {
    jsonImportBusy.value = false;
  }
}

async function handleJsonFileSelect(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 24 * 1024 * 1024) {
    jsonImportError.value = 'JSON 文件不能超过 24 MiB';
    return;
  }
  try {
    await submitCustomJson(await file.text());
  } catch {
    jsonImportError.value = '读取文件失败';
  }
}

function exportCustomJson() {
  window.location.href = '/api/custom-match/config?download=1';
}

async function copyImportEndpoint() {
  try {
    await navigator.clipboard.writeText(customImportEndpoint.value);
    showFeedback('已复制导入接口地址');
  } catch {
    jsonImportStatus.value = customImportEndpoint.value;
  }
}

async function uploadCustomLogo(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || logoBusy.value) return;
  if (file.size > 2 * 1024 * 1024) {
    logoMessage.value = '图片不能超过 2 MiB';
    return;
  }
  logoBusy.value = true;
  logoMessage.value = '正在上传…';
  try {
    const response = await fetch('/api/custom-logo', {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: await file.arrayBuffer(),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error?.message || '上传失败，请检查图片格式');
    logoMessage.value = '已上传并应用到顶栏、转场与 Showcase';
    showFeedback('赛事 Logo 已更新');
  } catch (err) {
    logoMessage.value = err instanceof Error ? err.message : '上传失败，请重试';
  } finally {
    logoBusy.value = false;
  }
}

async function deleteCustomLogo() {
  if (logoBusy.value) return;
  logoBusy.value = true;
  logoMessage.value = '正在清除…';
  try {
    const response = await fetch('/api/custom-logo', { method: 'DELETE' });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error?.message || '清除失败');
    logoMessage.value = '已移除自定义图片';
    showFeedback('已移除赛事 Logo 图片');
  } catch (err) {
    logoMessage.value = err instanceof Error ? err.message : '清除失败，请重试';
  } finally {
    logoBusy.value = false;
  }
}
const rollForm = reactive({ a: '', b: '' });
const autoForm = reactive({ bp: true, scenes: true, results: true, wsUrl: '' as string | null });
const selection = reactive({ edition: 's11', fixtureId: '', poolId: '', leftTeamId: '', rightTeamId: '' });
const localError = ref('');
const settingMessages = reactive<Record<string, string>>({});
const dirtySettings = new Set<string>();
const settingQueue = new Map<string, number>();
const settingVersions = new Map<string, number>();
const settingTimers = new Map<string, ReturnType<typeof setTimeout>>();
let drainingSettings = false;

const feedback = ref('');
const feedbackVisible = ref(false);
const feedbackKind = ref<'success' | 'undo'>('success');
let feedbackTimer: ReturnType<typeof setTimeout>;
function showFeedback(message: string, kind: 'success' | 'undo' = 'success') {
  clearTimeout(feedbackTimer);
  feedback.value = message;
  feedbackKind.value = kind;
  feedbackVisible.value = true;
  feedbackTimer = setTimeout(() => { feedbackVisible.value = false; }, 3200);
}

let initialized = '';
let matchKey = '';
let rollKey = '';
let autoKey = '';

watch(s, value => {
  if (!value) return;
  if (value.match.custom && !bundleLoaded.value) {
    bundleLoaded.value = true;
    void fetchCustomBundle();
  }
  if (initialized !== value.id) {
    initialized = value.id;
    feedbackVisible.value = false; localError.value = ''; dismissedNote.value = '';
    for (const timer of settingTimers.values()) clearTimeout(timer);
    settingTimers.clear(); settingQueue.clear(); dirtySettings.clear(); settingVersions.clear();
    for (const key of Object.keys(settingMessages)) delete settingMessages[key];
    Object.assign(selection, { edition: catalog.value?.edition || value.match.edition || 's11', fixtureId: '', poolId: '', leftTeamId: '', rightTeamId: '' });
  }
  const nextMatchKey = JSON.stringify([value.id, value.match.stageName, value.match.bestOf, value.match.bpRule, value.match.title, value.match.teams, value.match.mode, value.match.source, value.match.fmEzMultiplier, value.pool]);
  if (nextMatchKey !== matchKey) {
    matchKey = nextMatchKey;
    const fields = {
      stageName: value.match.stageName || '',
      bestOf: value.match.bestOf == null ? '' : String(value.match.bestOf),
      bpRule: value.match.bpRule || '',
      title: value.match.title,
      a: value.match.teams.a.name,
      b: value.match.teams.b.name,
      rosterA: formatRosterInput(value.match.teams.a.roster),
      rosterB: formatRosterInput(value.match.teams.b.roster),
      pool: value.pool.map(e => `${e.label} ${e.beatmapId} ${e.title}`).join('\n'),
      mode: value.match.mode,
      source: value.match.source,
      fmEzMultiplier: String(value.match.fmEzMultiplier ?? 1),
    };
    for (const [key, field] of Object.entries(fields)) {
      if (!dirtySettings.has(key)) (form as Record<string, string>)[key] = field;
    }
  }
  const nextRollKey = JSON.stringify([value.id, value.roll.a, value.roll.b]);
  if (nextRollKey !== rollKey) {
    rollKey = nextRollKey;
    if (!dirtySettings.has('roll-a')) rollForm.a = String(value.roll.a ?? '');
    if (!dirtySettings.has('roll-b')) rollForm.b = String(value.roll.b ?? '');
  }
  const nextAutoKey = JSON.stringify([value.id, value.auto]);
  if (autoKey !== nextAutoKey) {
    autoKey = nextAutoKey;
    if (!dirtySettings.has('auto')) {
      autoForm.bp = value.auto.bp;
      autoForm.scenes = value.auto.scenes;
      autoForm.results = value.auto.results;
      autoForm.wsUrl = value.auto.wsUrl ?? '';
    }
  }
});

const run = async (type: string, payload: unknown = {}) => {
  localError.value = '';
  const ok = await command(type, payload);
  if (ok) {
    const recorded = s.value?.warmup && type === 'display' ? '已手动切换热身播出画面。' : s.value?.history.at(-1)?.message || '';
    showFeedback(recorded || '操作已同步', type === 'undo' ? 'undo' : 'success');
  }
  return ok;
};

function parsePool(): PoolEntry[] {
  return form.pool.split('\n').filter(line => line.trim()).map((line, index) => {
    const match = line.trim().match(/^((?:[A-Z]{2,6}|[1-9]\d?K)\d*)\s+(\d+)(?:\s+(.+))?$/i);
    if (!match) throw new Error(`图池第 ${index + 1} 行：使用「标签 谱面ID 标题」格式（如 HD2、EZ1、HT1、FL1）`);
    const label = match[1]!.toUpperCase();
    const mod = /^([1-9]\d?K)/i.exec(label)?.[1] || /^([A-Z]{2,6})/i.exec(label)?.[1] || '';
    const existing = s.value?.pool.find(e => e.label === label) || s.value?.pool.find(e => e.beatmapId === Number(match[2]));
    return {
      id: existing?.id || label,
      label,
      mod,
      beatmapId: Number(match[2]),
      title: match[3] || '',
      artist: existing?.artist || '',
      difficulty: existing?.difficulty || '',
      ...(existing?.beatmapId === Number(match[2]) && existing.setId ? { setId: existing.setId } : {}),
    };
  });
}

function fixtureSelected() {
  const fixture = catalog.value?.fixtures.find(f => f.id === selection.fixtureId);
  selection.poolId = fixture?.pool?.id || '';
  selection.leftTeamId = fixture?.home?.team?.id || '';
  selection.rightTeamId = fixture?.away?.team?.id || '';
  scheduleSetting('import', true);
}

function scheduleSetting(key: string, immediate = false) {
  dirtySettings.add(key);
  settingMessages[key] = '等待同步…';
  const version = (settingVersions.get(key) || 0) + 1;
  settingVersions.set(key, version);
  clearTimeout(settingTimers.get(key));
  const enqueue = () => { settingTimers.delete(key); settingQueue.set(key, version); void drainSettings(); };
  if (immediate) enqueue();
  else settingTimers.set(key, setTimeout(enqueue, 450));
}

async function drainSettings() {
  if (drainingSettings || busy.value || connection.value !== 'synced') return;
  drainingSettings = true;
  try {
    while (settingQueue.size && !busy.value && connection.value === 'synced') {
      const [key, version] = settingQueue.entries().next().value!;
      settingQueue.delete(key);
      if (settingVersions.get(key) !== version) continue;
      const sessionId = s.value?.id;
      settingMessages[key] = '正在同步…';
      try {
        let type = 'setting';
        let payload: unknown;
        if (key === 'auto') {
          type = 'auto';
          payload = { bp: autoForm.bp, scenes: autoForm.scenes, results: autoForm.results, ...(s.value?.match.custom ? { wsUrl: autoForm.wsUrl } : {}) };
        } else if (key === 'bpRule') {
          type = 'set-bp-rule';
          payload = { value: form.bpRule };
        } else if (key === 'bestOf') {
          payload = { field: key, value: String(form.bestOf).trim() === '' ? null : Number(form.bestOf) };
        } else if (key === 'fmEzMultiplier') {
          const parsed = Number(form.fmEzMultiplier);
          if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3) throw new Error('FM EZ 倍率须为 1 到 3 之间的数字');
          payload = { field: key, value: parsed };
        } else if (key === 'roll-a' || key === 'roll-b') {
          const field = key === 'roll-a' ? 'a' : 'b';
          const raw = String(rollForm[field] ?? '').trim();
          type = 'set-roll';
          payload = { [field]: raw === '' ? null : Number(raw) };
        } else if (key === 'edition') {
          selection.fixtureId = ''; selection.poolId = ''; selection.leftTeamId = ''; selection.rightTeamId = '';
          type = 'load-edition';
          payload = { edition: selection.edition };
        } else if (key === 'import') {
          if (!selection.poolId || !selection.leftTeamId || !selection.rightTeamId) {
            throw new Error('请选择完整对阵与图池；选择完成后自动生效');
          }
          type = 'import-match';
          payload = { ...selection, title: form.title, stage: s.value?.match.stage, mode: form.mode, source: form.source };
        } else if (key === 'a' || key === 'b') {
          payload = { field: 'team-name', team: key, value: form[key] };
        } else if (key === 'rosterA' || key === 'rosterB') {
          const team = key === 'rosterA' ? 'a' : 'b';
          payload = { field: 'roster', team, value: parseRosterInput(form[key]) };
        } else {
          payload = { field: key, value: key === 'pool' ? parsePool() : form[key as keyof typeof form] };
        }
        let ok = await run(type, payload);
        if (!ok && error.value.startsWith('会话已被其他操作更新') && s.value?.id === sessionId && settingVersions.get(key) === version) {
          ok = await run(type, payload);
        }
        if (s.value?.id === sessionId && settingVersions.get(key) === version) {
          settingMessages[key] = ok ? '已同步' : error.value || '未同步，请检查后重新修改';
          if (ok) {
            dirtySettings.delete(key);
            if (key === 'auto' && s.value) {
              autoForm.bp = s.value.auto.bp;
              autoForm.scenes = s.value.auto.scenes;
              autoForm.results = s.value.auto.results;
              autoForm.wsUrl = s.value.auto.wsUrl ?? '';
            }
          }
        }
      } catch (e) {
        if (settingVersions.get(key) === version) settingMessages[key] = (e as Error).message;
      }
    }
  } finally { drainingSettings = false; }
}
watch([busy, connection], () => { void drainSettings(); });

const actionDialog = ref<HTMLDialogElement>();
const pendingAction = ref<{ label: string; message: string; execute: () => Promise<unknown> }>();

async function requestConfirmation(label: string, message: string, execute: () => Promise<unknown>) {
  pendingAction.value = { label, message, execute };
  await nextTick();
  if (pendingAction.value) actionDialog.value?.showModal();
}

function confirmAction() {
  const action = pendingAction.value;
  dismissAction();
  if (action && !disabled.value) void action.execute();
}

function dismissAction() {
  actionDialog.value?.close();
  pendingAction.value = undefined;
}

// A new automatic result can change the target of replay-last-map while the dialog is open.
watch([page, diagnostics, () => s.value?.id, () => s.value?.version, liveIpc, () => liveMap.value?.id], dismissAction);

function forceWinner(team: Team) {
  requestConfirmation('直接判胜', `将直接判「${names.value[team]}」获胜，并立即将观众画面切换到 Winner。误操作可撤销。`,
    () => run('winner', { team, force: true }));
}

function removeResult(result: MapResult, replay = false) {
  const label = replay ? '重赛本图' : '删除战报';
  const effect = replay ? '撤回战报并恢复本图准备状态' : '删除该局战报';
  requestConfirmation(label, `「${resultSummaryLabel(result)}」将${effect}，退回已计入的比分${exEnabled.value ? '和 EX' : ''}。`,
    () => replay ? run('replay-last-map') : run('delete-map-result', { id: result.id }));
}

// Dialogs (startup, initialize, clear records)
const startupDialog = ref<HTMLDialogElement>();
const startupChoice = computed(() => snapshot.value?.startupChoice);
watch([startupChoice, startupDialog], ([token, dialog]) => {
  if (token && dialog && !dialog.open) dialog.showModal();
  else if (!token) dialog?.close();
}, { immediate: true, flush: 'post' });
async function chooseStartup(fresh: boolean) {
  if (!startupChoice.value || disabled.value) return;
  const ok = await command(fresh ? 'next-match' : 'continue-match', { startupChoice: startupChoice.value });
  if (ok && fresh) {
    page.value = 'setup';
    diagnostics.value = false;
    showFeedback('上一场已存档，请选择新比赛。');
  }
}

const initializeDialog = ref<HTMLDialogElement>();
const initializeError = ref('');
const clearRecordsDialog = ref<HTMLDialogElement>();
const clearRecordsError = ref('');
const keepRoomBinding = ref(false);
const canKeepRoomBinding = computed(() => s.value?.auto.profile === 'stable-tourney' && !!s.value.auto.left && !!s.value.auto.right);
const hasMatchRecords = computed(() => !!s.value?.canUndo);
let initializeMatchId = '';

function openInitialize() {
  if (!s.value || disabled.value) return;
  initializeMatchId = s.value.id;
  initializeError.value = '';
  keepRoomBinding.value = !!roomScores.value;
  initializeDialog.value?.showModal();
}
function openClearRecords() {
  if (!s.value || disabled.value || !hasMatchRecords.value) return;
  clearRecordsError.value = '';
  clearRecordsDialog.value?.showModal();
}
async function clearAllRecords() {
  if (await run('clear-records')) {
    clearRecordsDialog.value?.close();
    clearRecordsError.value = '';
  } else clearRecordsError.value = error.value || '未能撤销，请稍后重试。';
}
async function initializeMatch() {
  if (s.value?.id !== initializeMatchId) {
    initializeError.value = '比赛已切换，请关闭后重新操作。';
    return;
  }
  if (await run('next-match', { keepRoomBinding: keepRoomBinding.value })) {
    initializeDialog.value?.close();
    page.value = keepRoomBinding.value ? 'live' : 'setup';
    diagnostics.value = false;
  } else initializeError.value = error.value || '初始化未完成，请稍后重试。';
}

async function openSetupTab(tab: 'match' | 'game' | 'obs') {
  page.value = 'setup';
  diagnostics.value = false;
  setupTab.value = tab;
  await nextTick();
  document.getElementById(`setup-tab-${tab}`)?.focus({ preventScroll: true });
}

const setupSource = computed(() => s.value?.match.custom
  ? (s.value.match.provenance === 'custom-import' ? '外部 JSON 导入' : '本地赛事资料')
  : ({
    'oclr-streaming': 'OCLR 直播任务',
    oclr: 'OCLR 已发布资料',
    'oclr-archive': 'OCLR 历史资料',
    manual: '人工资料',
  }[s.value?.match.provenance || ''] || '本场已载入资料'));

const setupGameStatus = computed(() => connection.value !== 'synced'
  ? '控制台连接中断'
  : live.value?.tosu.status === 'live' && setupRoom.value
    ? (live.value.sources?.tosu === 'simulated' ? '模拟房间已连接' : '比赛房间已连接')
    : live.value?.tosu.status === 'live'
      ? '已连 tosu · 等待进房'
      : '未连接 tosu');

const setupAttention = computed(() => {
  const items: string[] = [];
  if (connection.value !== 'synced') items.push('控制台连接中断，等待重新同步');
  if (!setupRoom.value) items.push(setupGameStatus.value);
  if (obs.unreachable || obs.state?.phase !== 'ready') items.push(obs.status);
  else if (!obs.state.regular || !obs.state.ex || !obs.state.scenes.includes(obs.state.regular) || !obs.state.scenes.includes(obs.state.ex)) items.push('OBS 比赛场景待配置');
  if (obs.state?.streamChat === 'pending') items.push('弹幕源待配置');
  if (!s.value?.pool.length) items.push('图池尚未载入，可稍后补充');
  return items;
});

const followOptions = [
  { key: 'bp', label: '自动 Ban / Pick', description: '大厅选图按当前顺位自动标记；未开打前换图自动替换' },
  { key: 'scenes', label: '自动切换画面', description: '标 Pick 后 7.5s 切 Playing、开打切 Playing、离开 Ranking 回图池' },
  { key: 'results', label: '自动计胜', description: '连续 Playing → Ranking 稳定出分即 +1 并写战报（脱离 BP 限制）' },
] as const;

const operationTime = (value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour12: false });

// Global popovers dismiss & Alt+1..5 shortcuts
const onDocumentClick = () => {
  if (cardPopover.value) cardPopover.value = null;
  if (pausePicker.value) pausePicker.value = null;
};
const onKey = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && (cardPopover.value || pausePicker.value)) {
    cardPopover.value = null;
    pausePicker.value = null;
    return;
  }
  if (page.value !== 'live' || diagnostics.value || cardPopover.value || pausePicker.value || event.shiftKey || event.repeat) return;
  if (event.isComposing || document.querySelector('dialog[open], [role="listbox"]') || event.ctrlKey || event.metaKey || !event.altKey || event.defaultPrevented || disabled.value) return;
  const element = event.target as HTMLElement;
  if (element?.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(element?.tagName || '')) return;
  const shortcuts: Record<string, string> = { '1': 'waiting', '2': 'roll', '3': 'mappool', '4': 'playing', '5': 'victory' };
  const key = event.code.startsWith('Digit') ? event.code.slice(5) : event.key;
  if (shortcuts[key]) { event.preventDefault(); void display(shortcuts[key]!); }
};

onMounted(() => {
  window.addEventListener('message', previewReady);
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('keydown', onKey);
  previewHeartbeat = setInterval(sharePreview, 5000);
  pauseClockTimer = setInterval(() => {
    if (pauseTimer.value || resumeAt.value) pauseClockNow.value = Date.now();
  }, 250);
  document.body.classList.add('is-control');
  if (desktopMode) document.body.classList.add('is-desktop-shell');
  applyConsoleAccent(accentColor.value);
});
watch(accentColor, value => {
  if (document.body.classList.contains('is-control')) applyConsoleAccent(value);
});
onUnmounted(() => {
  window.removeEventListener('message', previewReady);
  document.removeEventListener('click', onDocumentClick);
  window.removeEventListener('keydown', onKey);
  clearTimeout(feedbackTimer);
  clearInterval(previewHeartbeat);
  clearInterval(pauseClockTimer);
  for (const timer of settingTimers.values()) clearTimeout(timer);
  settingQueue.clear();
  document.body.classList.remove('is-control', 'is-desktop-shell');
  clearConsoleAccent();
});
</script>

<template>
  <main class="console-app" :class="{ 'motion-ready': motionReady, 'is-desktop': desktopMode }">
    <!-- 1. Single Unified Top Command Bar -->
    <header class="topbar">
      <div class="topbar-left">
        <span v-if="!desktopMode" class="brand-chip">{{ s?.match.custom ? 'CUSTOM MATCH' : `OCLR ${s?.match.edition?.toUpperCase() || 'S11'}` }}</span>
        <div class="seg-nav" role="group" aria-label="控制台页面">
          <button type="button" :aria-pressed="page === 'live' && !diagnostics" :class="{ active: page === 'live' && !diagnostics }" @click="page = 'live'; diagnostics = false">比赛现场</button>
          <button type="button" :aria-pressed="page === 'setup' && !diagnostics" :class="{ active: page === 'setup' && !diagnostics }" @click="page = 'setup'; diagnostics = false">比赛配置</button>
        </div>
        <a v-if="!desktopMode" class="top-link" href="/showcase" data-desktop-page="showcase">Showcase ↗</a>
        <a class="top-link" href="/overlay" data-desktop-link="overlay" target="_blank" rel="noopener">观众画面 ↗</a>
      </div>

      <!-- Center First-Class Scoreboard -->
      <div v-if="s" class="scoreboard" aria-label="系列比分一等控制">
        <div class="score-team a">
          <span class="team-label" :title="names.a">{{ names.a }}</span>
          <div class="stepper">
            <button type="button" aria-label="红队减一" :disabled="disabled || series.a <= 0" @click="stepSeries('a', -1)">−</button>
            <span class="num">{{ series.a }}</span>
            <button type="button" aria-label="红队加一" :disabled="disabled || !canIncrementSeries('a')" @click="stepSeries('a', 1)">+</button>
          </div>
        </div>
        <div class="score-mid">
          <span class="score-colon">:</span>
          <span class="format-pill" :class="{ warmup: s.warmup, mp: !s.warmup && tiebreakerScore }" :title="hasSeriesManualDiff ? '系列比分已手动调整，与已计入战报数不同' : undefined">
            {{ topFormatPill }}{{ hasSeriesManualDiff && !s.warmup ? ' · 手调' : '' }}
          </span>
        </div>
        <div class="score-team b">
          <span class="team-label" :title="names.b">{{ names.b }}</span>
          <div class="stepper">
            <button type="button" aria-label="蓝队减一" :disabled="disabled || series.b <= 0" @click="stepSeries('b', -1)">−</button>
            <span class="num">{{ series.b }}</span>
            <button type="button" aria-label="蓝队加一" :disabled="disabled || !canIncrementSeries('b')" @click="stepSeries('b', 1)">+</button>
          </div>
        </div>
      </div>
      <div v-else class="scoreboard"><span class="format-pill">正在连接本场比赛…</span></div>

      <!-- Right Top Utilities -->
      <div class="topbar-right">
        <button type="button" class="status-dot-btn" :title="setupGameStatus" @click="openSetupTab('game')">
          <span class="dot" :class="tosuDotClass"></span>tosu
        </button>
        <button type="button" class="status-dot-btn" :title="obs.status" @click="openSetupTab('obs')">
          <span class="dot" :class="obsDotClass"></span>OBS
        </button>
        <button v-if="s" type="button" class="btn-toggle" :class="{ on: s.warmup }" :aria-pressed="s.warmup" :disabled="disabled" title="热身模式下观众端隐藏系列比分与赢图位，暂不自动计胜" @click="run('warmup', { enabled: !s.warmup })">
          <span class="toggle-dot" aria-hidden="true"></span>Warm-up<span v-if="s.warmup" class="toggle-state">开</span>
        </button>
        <button v-if="s" type="button" class="btn-pause" :class="{ on: s.paused }" :disabled="disabled"
          :title="s.paused ? `结束暂停 → ${sceneLabels[s.returnScene as Scene] || '原画面'}` : '暂停比赛'" @click="togglePausePicker($event)">
          {{ s.paused ? '结束暂停' : '暂停 ▾' }}
        </button>
        <span v-if="s" class="topbar-divider" aria-hidden="true"></span>
        <button v-if="s" type="button" class="btn-undo" :disabled="disabled || !s.canUndo" :title="lastUndoHint" @click="run('undo')">撤销上一步</button>
      </div>
    </header>

    <p v-if="!s" class="operator-empty">正在连接本场比赛。连接恢复后会自动显示原有记录。</p>

    <template v-if="s">
      <!-- Non-blocking Alert Strip -->
      <div v-if="alertBanner" class="alert-strip" :class="alertBanner.tone" role="status">
        <span>{{ alertBanner.text }}</span>
        <button v-if="alertBanner.dismissible" type="button" @click="dismissAlert">知道了</button>
      </div>

      <!-- Diagnostics View -->
      <section v-if="diagnostics" class="card diagnostics-card" aria-label="维护详情">
        <div class="operator-section-head">
          <h2>维护详情</h2>
          <button type="button" class="btn-xs" @click="diagnostics = false">返回</button>
        </div>
        <p class="muted-text">连接、原始读数与存储状态供维护人员检查。比赛中无需操作这些字段。</p>
        <dl class="operator-diagnostics">
          <dt>控制台同步</dt><dd>{{ connection }} · schema v{{ s.schema }} · v{{ s.version }}</dd>
          <dt>游戏数据</dt><dd>{{ live?.tosu.status }} · {{ live?.tosu.updatedAt || '尚无有效数据' }}</dd>
          <dt>赛事资料</dt><dd>{{ live?.oclr.status }} · {{ live?.oclr.error || '—' }}</dd>
          <dt>存储</dt><dd>{{ snapshot?.persistence }}</dd>
          <dt>房间 / IPC</dt><dd>{{ live?.tosu.data?.tourney?.teams.left || '—' }} / {{ live?.tosu.data?.tourney?.teams.right || '—' }} · {{ live?.tosu.data?.tourney?.ipcState ?? '—' }}</dd>
          <dt>当前谱面</dt><dd>{{ live?.tosu.data?.beatmap.id ?? '—' }}</dd>
          <dt>自动观察器</dt><dd>{{ live?.note }}</dd>
        </dl>
      </section>

      <!-- Setup Page -->
      <div v-else-if="page === 'setup'" class="setup-view">
        <div class="setup-main">
          <div class="setup-tabs" role="tablist" aria-label="配置类别">
            <button id="setup-tab-match" type="button" role="tab" :aria-selected="setupTab === 'match'" :class="{ active: setupTab === 'match' }" @click="setupTab = 'match'">
              <strong>本场资料</strong><small>{{ setupSource }} · 队伍与图池</small>
            </button>
            <button id="setup-tab-game" type="button" role="tab" :aria-selected="setupTab === 'game'" :class="{ active: setupTab === 'game' }" @click="setupTab = 'game'">
              <strong>游戏数据</strong><small>{{ setupGameStatus }} · 自动跟随 {{ enabledFollows }}/3</small>
            </button>
            <button id="setup-tab-obs" type="button" role="tab" :aria-selected="setupTab === 'obs'" :class="{ active: setupTab === 'obs' }" @click="setupTab = 'obs'">
              <strong>OBS</strong><small>{{ obs.status }}</small>
            </button>
          </div>

          <section v-show="setupTab === 'match'" class="card setup-card">
            <div class="operator-section-head"><h3>本场比赛配置</h3><span class="setup-badge">{{ setupSource }}</span></div>
            <StreamingAccess v-if="snapshot && !s.match.custom" :snapshot="snapshot" :disabled="disabled" />

            <details class="setup-details"><summary>编辑本场显示 <span>{{ stageSummary }} · {{ s.match.mode }}</span></summary>
              <div class="setup-meta">
                <label>比赛标题<input v-model="form.title" aria-label="比赛标题" maxlength="160" @input="scheduleSetting('title')" @blur="dirtySettings.has('title') && scheduleSetting('title', true)"><span class="operator-hint">{{ settingMessages.title }}</span></label>
                <p v-if="exhibition" class="muted-text">阶段：{{ stageSummary }}</p>
                <label v-else-if="!s.match.custom">阶段<ControlSelect :value="s.match.stage" :disabled="disabled" @change="run('set-stage', { stage: $event })"><option value="group">小组赛 · BO11</option><option value="elimination">淘汰赛 · BO11</option><option value="final">决赛 · BO13</option></ControlSelect></label>
                <label v-if="s.match.custom">比赛阶段名称<input v-model="form.stageName" aria-label="比赛阶段名称" maxlength="80" @input="scheduleSetting('stageName')" @blur="dirtySettings.has('stageName') && scheduleSetting('stageName', true)"><span class="operator-hint">{{ settingMessages.stageName || '名称独立于 BO，可自由填写' }}</span></label>
                <label v-if="s.match.custom">BO<input v-model="form.bestOf" aria-label="BO" type="number" min="1" max="31" step="2" @input="scheduleSetting('bestOf')" @blur="dirtySettings.has('bestOf') && scheduleSetting('bestOf', true)"><span class="operator-hint">{{ settingMessages.bestOf || '填写明确的奇数（1–31）；不明确请留空等待' }}</span></label>
                <label>常规人数<ControlSelect v-model="form.mode" aria-label="常规人数" @change="scheduleSetting('mode', true)"><option v-if="s.match.custom || exhibition">1v1</option><option v-if="s.match.custom || exhibition">2v2</option><option>3v3</option><option>4v4</option></ControlSelect><span class="operator-hint">{{ settingMessages.mode }}</span></label>
              </div>
              <div v-if="s.match.custom" class="setup-meta setup-rules-grid">
                <label>每队 Ban 数量
                  <ControlSelect :value="String(banCount)" aria-label="每队 Ban 数量" :disabled="disabled" @change="value => run('setting', { field: 'banCount', value: Number(value) })">
                    <option value="0">0 Ban（无禁用）</option>
                    <option value="1">1 Ban</option>
                    <option value="2">2 Ban</option>
                    <option value="3">3 Ban</option>
                    <option value="4">4 Ban</option>
                  </ControlSelect>
                  <span class="operator-hint">顶栏与图池 Ban 槽随此数量同步</span>
                </label>
                <label>FM 中 EZ 倍率
                  <input v-model="form.fmEzMultiplier" aria-label="FM 中 EZ 倍率" type="number" min="1" max="3" step="0.05" list="fm-ez-presets" @input="scheduleSetting('fmEzMultiplier')" @blur="dirtySettings.has('fmEzMultiplier') && scheduleSetting('fmEzMultiplier', true)">
                  <datalist id="fm-ez-presets">
                    <option value="1">1（不加成）</option>
                    <option value="1.5">1.5×</option>
                    <option value="1.75">1.75×</option>
                    <option value="1.8">1.8×</option>
                    <option value="2">2×</option>
                  </datalist>
                  <span class="operator-hint">{{ settingMessages.fmEzMultiplier || '1 为关闭加成（采用客户端原分）；支持 1–3 自定义' }}</span>
                </label>
                <label class="operator-check">
                  <input type="checkbox" :checked="!allowSameModBan" :disabled="disabled" @change="run('setting', { field: 'allowSameModBan', value: !($event.target as HTMLInputElement).checked })">
                  禁止同队重复 Ban 同 Mod（HD/HR/DT）
                </label>
                <label class="operator-check">
                  <input type="checkbox" :checked="exEnabled" :disabled="disabled || s.match.mode === '1v1'" @change="run('setting', { field: 'exEnabled', value: ($event.target as HTMLInputElement).checked })">
                  启用 EX 规则（OCLR 减员模式）
                </label>
              </div>
              <div v-if="s.match.custom" class="custom-logo-controls">
                <label>赛事 Logo（顶栏 / 转场 / Showcase）
                  <ControlSelect :value="logoMode" aria-label="赛事 Logo 显示方式" :disabled="disabled" @change="value => run('setting', { field: 'logoMode', value })">
                    <option value="text">显示赛事文字标题</option>
                    <option value="image" :disabled="!logoUrl">显示自定义图片{{ logoUrl ? '' : '（请先上传）' }}</option>
                    <option value="hidden">隐藏赛事 Logo</option>
                  </ControlSelect>
                </label>
                <div class="custom-logo-actions">
                  <input ref="logoInput" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden @change="uploadCustomLogo">
                  <button type="button" :disabled="disabled || logoBusy" @click="logoInput?.click()">{{ logoUrl ? '更换 Logo 图片' : '上传 Logo 图片' }}</button>
                  <button v-if="logoUrl" type="button" class="btn-danger-ghost" :disabled="disabled || logoBusy" @click="deleteCustomLogo">移除图片</button>
                  <img v-if="logoUrl" class="custom-logo-preview" :src="logoUrl" alt="已上传的赛事 Logo 预览" />
                </div>
                <span class="operator-hint">{{ logoMessage || '支持 PNG / JPEG / WebP / SVG（最大 2 MiB），自动同步到顶栏、转场与 Showcase。' }}</span>
                <div class="custom-accent-row">
                  <span class="custom-accent-label">主题强调色</span>
                  <div class="custom-accent-swatches" role="group" aria-label="主题强调色预设">
                    <button v-for="preset in ACCENT_PRESETS" :key="preset.hex" type="button"
                      class="accent-swatch" :class="{ active: accentColor.toLowerCase() === preset.hex }"
                      :style="{ backgroundColor: preset.hex }"
                      :title="`${preset.label} ${preset.hex}`" :aria-label="`主题强调色：${preset.label}`"
                      :disabled="disabled"
                      @click="run('setting', { field: 'accentColor', value: preset.hex })"></button>
                    <input type="color" class="accent-color-picker" aria-label="自定义主题强调色"
                      :value="accentColor" :disabled="disabled"
                      @change="run('setting', { field: 'accentColor', value: ($event.target as HTMLInputElement).value })">
                    <button v-if="accentColor.toLowerCase() !== '#d9483b'" type="button" class="btn-ghost-sm" :disabled="disabled"
                      @click="run('setting', { field: 'accentColor', value: '' })">重置</button>
                  </div>
                </div>
                <label class="operator-check">
                  <input type="checkbox" :checked="showStreamChat" :disabled="disabled"
                    @change="run('setting', { field: 'showStreamChat', value: ($event.target as HTMLInputElement).checked })">
                  显示右下角直播间弹幕窗（开启后在 /overlay 与 /showcase?clean=1 预留暗底弹幕岛供 OBS 合成）
                </label>
                <label class="operator-check">
                  <input type="checkbox" :checked="showVictoryRecap" :disabled="disabled"
                    @change="run('setting', { field: 'showVictoryRecap', value: ($event.target as HTMLInputElement).checked })">
                  在 Winner 画面显示逐图战报（默认关闭，开启后右侧展示完整 SERIES SCORECARD）
                </label>
              </div>
            </details>

            <details v-if="!s.match.custom && !exhibition" class="setup-details"><summary>从 OCLR 已发布资料选择 <span>{{ selection.edition.toUpperCase() }}</span></summary>
              <div class="operator-inline"><label>赛季 slug<input v-model="selection.edition" maxlength="80" @input="scheduleSetting('edition')" @blur="dirtySettings.has('edition') && scheduleSetting('edition', true)"><span class="operator-hint">{{ settingMessages.edition }}</span></label></div>
              <p v-if="catalog?.kind === 'historical_archive'" class="operator-hint">{{ catalog.edition?.toUpperCase() }} 历史归档 · {{ catalog.capturedOn }} · 历史比分仅作参考，本地播出从零开始。</p>
              <p v-for="warning in catalog?.warnings" :key="warning" class="operator-hint">{{ warning }}</p>
              <div class="setup-meta">
                <label>场次<ControlSelect v-model="selection.fixtureId" @change="fixtureSelected"><option value="">未选择 / 人工对阵</option><option v-for="f in catalog?.fixtures.filter(f => !f.exhibition)" :key="f.id" :value="f.id">{{ f.roundName }} {{ f.label }}</option></ControlSelect></label>
                <label>图池<ControlSelect v-model="selection.poolId" @change="scheduleSetting('import', true)"><option value="">请选择</option><option v-for="p in catalog?.pools" :key="p.id" :value="p.id">{{ p.name }}</option></ControlSelect></label>
                <label>左队<ControlSelect v-model="selection.leftTeamId" @change="scheduleSetting('import', true)"><option value="">请选择</option><option v-for="t in catalog?.teams" :key="t.id!" :value="t.id">{{ t.name }}</option></ControlSelect></label>
                <label>右队<ControlSelect v-model="selection.rightTeamId" @change="scheduleSetting('import', true)"><option value="">请选择</option><option v-for="t in catalog?.teams" :key="t.id!" :value="t.id">{{ t.name }}</option></ControlSelect></label>
              </div>
              <p role="status" class="operator-hint">{{ settingMessages.import || '选择完整资料后立即使用；不改变已有比赛进度。' }}</p>
            </details>

            <details v-if="s.match.custom && bundle" class="setup-details" open>
              <summary>赛事资料包选场 <span>{{ bundle.tournament.title || '已导入资料包' }} · {{ bundle.teams.length }} 队 · {{ bundle.pools.length }} 图池{{ bundle.matches.length ? ` · ${bundle.matches.length} 场` : '' }}</span></summary>
              <div class="setup-meta">
                <label v-if="bundle.matches.length">场次
                  <ControlSelect :value="bundleSelection.matchId" :disabled="disabled || bundleBusy" aria-label="资料包场次" @change="onBundleMatchChange">
                    <option value="">自由配对 / 临时对阵</option>
                    <option v-for="m in bundle.matches" :key="m.id" :value="m.id">{{ m.stageName ? `${m.stageName} · ` : '' }}{{ m.label }}</option>
                  </ControlSelect>
                </label>
                <label>图池
                  <ControlSelect :value="bundleSelection.poolId" :disabled="disabled || bundleBusy" aria-label="资料包图池" @change="onBundlePoolChange">
                    <option value="">保留当前图池</option>
                    <option v-for="p in bundle.pools" :key="p.id" :value="p.id">{{ p.name }}（{{ p.mapCount }} 图）</option>
                  </ControlSelect>
                </label>
                <label>左队（红）
                  <div class="bundle-team-select">
                    <span class="team-flag-thumb team-flag-thumb--sm team-flag-thumb--a">
                      <img v-if="selectedBundleTeam(bundleSelection.leftTeamId)?.flagUrl" :src="selectedBundleTeam(bundleSelection.leftTeamId)!.flagUrl!" alt="" />
                      <template v-else>{{ teamInitial(selectedBundleTeam(bundleSelection.leftTeamId)?.name || '?') }}</template>
                    </span>
                    <ControlSelect v-model="bundleSelection.leftTeamId" :disabled="disabled || bundleBusy" aria-label="资料包左队">
                      <option value="">请选择</option>
                      <option v-for="t in bundle.teams" :key="t.id" :value="t.id">{{ t.name }}</option>
                    </ControlSelect>
                  </div>
                </label>
                <label>右队（蓝）
                  <div class="bundle-team-select">
                    <span class="team-flag-thumb team-flag-thumb--sm team-flag-thumb--b">
                      <img v-if="selectedBundleTeam(bundleSelection.rightTeamId)?.flagUrl" :src="selectedBundleTeam(bundleSelection.rightTeamId)!.flagUrl!" alt="" />
                      <template v-else>{{ teamInitial(selectedBundleTeam(bundleSelection.rightTeamId)?.name || '?') }}</template>
                    </span>
                    <ControlSelect v-model="bundleSelection.rightTeamId" :disabled="disabled || bundleBusy" aria-label="资料包右队">
                      <option value="">请选择</option>
                      <option v-for="t in bundle.teams" :key="t.id" :value="t.id">{{ t.name }}</option>
                    </ControlSelect>
                  </div>
                </label>
                <label>本场阶段
                  <input v-model="bundleSelection.stageName" aria-label="切场阶段名称" maxlength="80" :disabled="disabled || bundleBusy" placeholder="例如 Round of 16">
                </label>
                <label>本场 BO
                  <input v-model="bundleSelection.bestOf" aria-label="切场 BO" type="number" min="1" max="31" step="2" :disabled="disabled || bundleBusy" placeholder="奇数 1–31">
                </label>
              </div>
              <div class="json-import-actions">
                <button type="button" :class="{ 'btn-primary': !hasMatchRecords }" :disabled="disabled || !canApplyBundle" @click="applyBundleSelection(false)">应用到当前场</button>
                <button type="button" :class="{ 'btn-primary': hasMatchRecords }" :disabled="disabled || !canApplyBundle" @click="applyBundleSelection(true)">存档并切换为新场</button>
                <button type="button" class="btn-ghost-sm" :disabled="disabled || bundleBusy || (!bundleSelection.leftTeamId && !bundleSelection.rightTeamId)" @click="swapBundleTeams">交换红蓝</button>
                <button type="button" class="btn-ghost-sm" :disabled="disabled || bundleBusy" @click="toggleBundlePoolEditor">{{ bundlePoolEditorOpen ? '收起图池编辑' : '+ 新增 / 更新图池' }}</button>
                <button type="button" class="btn-ghost-sm" :disabled="bundleBusy" @click="exportBundleJson(false)">导出纯文本</button>
                <button type="button" class="btn-ghost-sm" :disabled="bundleBusy" @click="exportBundleJson(true)">导出含图包</button>
                <button type="button" class="btn-danger-ghost btn-ghost-sm" :disabled="disabled || bundleBusy" @click="clearCustomBundle">清除资料包</button>
              </div>
              <div v-if="bundlePoolEditorOpen" class="bundle-pool-editor">
                <div class="setup-meta">
                  <label>操作
                    <ControlSelect :value="bundlePoolForm.targetId" :disabled="disabled || bundleBusy" aria-label="新增或更新图池" @change="loadBundlePoolForm">
                      <option value="">新建一套图池</option>
                      <option v-for="p in bundle.pools" :key="p.id" :value="p.id">更新：{{ p.name }}</option>
                    </ControlSelect>
                  </label>
                  <label>图池名称
                    <input v-model="bundlePoolForm.name" aria-label="资料包图池名称" maxlength="120" :disabled="disabled || bundleBusy" placeholder="例如 瑞士轮 2">
                  </label>
                  <label>阶段名称
                    <input v-model="bundlePoolForm.stageName" aria-label="资料包图池阶段" maxlength="80" :disabled="disabled || bundleBusy" placeholder="例如 Swiss 2">
                  </label>
                  <label>BO
                    <input v-model="bundlePoolForm.bestOf" aria-label="资料包图池 BO" type="number" min="1" max="31" step="2" :disabled="disabled || bundleBusy" placeholder="奇数 1–31">
                  </label>
                </div>
                <label>谱面列表 · 每行「标签 谱面ID 标题」（支持 NM/HD/HR/DT/EZ/HT/FL/FM/CA/TB/SV）
                  <textarea v-model="bundlePoolForm.entriesText" rows="6" spellcheck="false" :disabled="disabled || bundleBusy" placeholder="NM1 2852980 标题&#10;HD1 4842520 标题&#10;EZ1 209276 标题&#10;TB1 2452465 标题"></textarea>
                </label>
                <div class="json-import-actions">
                  <button type="button" class="btn-primary" :disabled="disabled || bundleBusy" @click="saveBundlePool">保存到资料包</button>
                  <button type="button" class="btn-ghost-sm" :disabled="bundleBusy" @click="bundlePoolEditorOpen = false">取消</button>
                </div>
              </div>
              <p v-if="bundleSelection.leftTeamId && bundleSelection.leftTeamId === bundleSelection.rightTeamId" class="operator-error" role="alert">左右队伍不能相同</p>
              <p v-else-if="bundleError" class="operator-error" role="alert">{{ bundleError }}</p>
            </details>

            <details v-if="s.match.custom" class="setup-details"><summary>导入 / 导出比赛 JSON <span>单场配置 / 整届资料包</span></summary>
              <div class="json-import-actions">
                <input ref="jsonImportInput" type="file" accept="application/json,.json" hidden @change="handleJsonFileSelect">
                <button type="button" :disabled="disabled || jsonImportBusy" @click="jsonImportInput?.click()">{{ jsonImportBusy ? '导入中…' : '选择 JSON 文件' }}</button>
                <button type="button" :disabled="disabled || jsonImportBusy" @click="jsonPasteOpen = !jsonPasteOpen">{{ jsonPasteOpen ? '收起粘贴框' : '粘贴 JSON' }}</button>
                <button type="button" :disabled="disabled || jsonImportBusy" @click="exportCustomJson">导出当前单场</button>
                <button type="button" class="btn-ghost-sm" :disabled="jsonImportBusy" @click="downloadBundleTemplate">下载赛事包模板</button>
              </div>
              <label class="operator-check">
                <input v-model="jsonImportMerge" type="checkbox" :disabled="disabled || jsonImportBusy">
                资料包导入时增量合并（保留已有队伍、已缓存队旗与旧图池）
              </label>
              <label class="operator-check">
                <input v-model="jsonImportReset" type="checkbox" :disabled="disabled || jsonImportBusy">
                单场导入前先存档并初始化新场
              </label>
              <div v-if="jsonPasteOpen" class="json-paste-box">
                <textarea v-model="jsonPasteText" rows="6" spellcheck="false" aria-label="粘贴比赛配置 JSON"
                  placeholder='支持单场（custom-match-config-v1）或整届赛事包（custom-tournament-bundle-v1）JSON'></textarea>
                <div class="json-import-actions">
                  <button type="button" class="btn-primary" :disabled="disabled || jsonImportBusy || !jsonPasteText.trim()" @click="submitCustomJson(jsonPasteText)">导入 JSON</button>
                  <button type="button" class="btn-ghost-sm" :disabled="jsonImportBusy || !jsonPasteText" @click="jsonPasteText = ''">清空</button>
                </div>
              </div>
              <div class="json-api-row">
                <span class="muted-sub">本机推送接口</span>
                <code class="json-api-code">POST {{ customImportEndpoint }}</code>
                <button type="button" class="btn-ghost-sm" @click="copyImportEndpoint">复制</button>
              </div>
              <p v-if="jsonImportError" class="operator-error" role="alert">{{ jsonImportError }}</p>
              <p v-else-if="jsonImportStatus" class="operator-hint" role="status">{{ jsonImportStatus }}</p>
              <p v-for="warning in jsonImportWarnings" :key="warning" class="operator-hint">{{ warning }}</p>
            </details>

            <details id="team-roster-settings" class="setup-details"><summary>手动编辑队伍、名单与图池 <span>{{ rosterSummaryText('a') }} · {{ rosterSummaryText('b') }} · 图池 {{ s.pool.length }} 张</span></summary>
              <div class="setup-teams">
                <div>
                  <label>左队名称<input v-model="form.a" :readonly="automaticTeamNames" aria-label="左队名称" maxlength="80" @input="scheduleSetting('a')" @blur="dirtySettings.has('a') && scheduleSetting('a', true)"><span class="operator-hint">{{ settingMessages.a || (automaticTeamNames ? '从 tosu 房间左队自动读取' : '') }}</span></label>
                  <div v-if="s.match.custom" class="team-flag-control">
                    <span class="team-flag-thumb team-flag-thumb--a">
                      <img v-if="teamFlagUrl('a')" :src="teamFlagUrl('a')!" alt="左队旗帜预览" />
                      <template v-else>{{ teamInitial(s.match.teams.a.name) }}</template>
                    </span>
                    <input ref="flagInputA" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden @change="uploadTeamFlag('a', $event)">
                    <button type="button" class="btn-ghost-sm" :disabled="disabled || flagBusy.a" @click="flagInputA?.click()">{{ teamFlagUrl('a') ? '更换队旗' : '上传队旗' }}</button>
                    <button v-if="teamFlagUrl('a')" type="button" class="btn-danger-ghost btn-ghost-sm" :disabled="disabled || flagBusy.a" @click="deleteTeamFlag('a')">移除</button>
                  </div>
                  <span v-if="flagMessage.a" class="operator-error">{{ flagMessage.a }}</span>
                  <label>左队名单 · 每行「用户名,UID,tier（可选）」<textarea v-model="form.rosterA" rows="4" placeholder="Alice,12345,C&#10;Bob,67890,t1" @input="scheduleSetting('rosterA')" @blur="dirtySettings.has('rosterA') && scheduleSetting('rosterA', true)"></textarea><span class="operator-hint">{{ settingMessages.rosterA }}</span></label>
                </div>
                <div>
                  <label>右队名称<input v-model="form.b" :readonly="automaticTeamNames" aria-label="右队名称" maxlength="80" @input="scheduleSetting('b')" @blur="dirtySettings.has('b') && scheduleSetting('b', true)"><span class="operator-hint">{{ settingMessages.b || (automaticTeamNames ? '从 tosu 房间右队自动读取' : '') }}</span></label>
                  <div v-if="s.match.custom" class="team-flag-control">
                    <span class="team-flag-thumb team-flag-thumb--b">
                      <img v-if="teamFlagUrl('b')" :src="teamFlagUrl('b')!" alt="右队旗帜预览" />
                      <template v-else>{{ teamInitial(s.match.teams.b.name) }}</template>
                    </span>
                    <input ref="flagInputB" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden @change="uploadTeamFlag('b', $event)">
                    <button type="button" class="btn-ghost-sm" :disabled="disabled || flagBusy.b" @click="flagInputB?.click()">{{ teamFlagUrl('b') ? '更换队旗' : '上传队旗' }}</button>
                    <button v-if="teamFlagUrl('b')" type="button" class="btn-danger-ghost btn-ghost-sm" :disabled="disabled || flagBusy.b" @click="deleteTeamFlag('b')">移除</button>
                  </div>
                  <span v-if="flagMessage.b" class="operator-error">{{ flagMessage.b }}</span>
                  <label>右队名单 · 每行「用户名,UID,tier（可选）」<textarea v-model="form.rosterB" rows="4" placeholder="Alice,12345,C&#10;Bob,67890,t1" @input="scheduleSetting('rosterB')" @blur="dirtySettings.has('rosterB') && scheduleSetting('rosterB', true)"></textarea><span class="operator-hint">{{ settingMessages.rosterB }}</span></label>
                </div>
                <label>本场图池 · 每行「标签 谱面ID 标题」<textarea v-model="form.pool" rows="7" placeholder="HD2 谱面ID 标题" spellcheck="false" @input="scheduleSetting('pool')" @blur="dirtySettings.has('pool') && scheduleSetting('pool', true)"></textarea><span class="operator-hint">{{ settingMessages.pool }}</span></label>
              </div>
            </details>

            <LdcS2Panel
              v-if="s.match.custom"
              :config="ldcConfig"
              :teams="s.match.teams"
              :observed-players="observedPlayers"
              :disabled="disabled"
              @update="payload => run('set-ldc-s2', payload)"
            />

            <label v-if="s.match.custom">BP 流程
              <ControlSelect :value="s.match.bpPreset || ''" aria-label="BP 流程" @change="value => run('set-bp-preset', { value: value || null })">
                <option value="">自由操作／自定义 BP 顺序</option>
                <option value="single-ban-alternate">双方各一次 Ban → 自动交替 Pick（无二轮 Ban）</option>
              </ControlSelect>
              <span class="operator-hint">常规单轮 Ban 流程可直接选择；先 Ban / 先 Pick 在「开场 / Roll」核对。</span>
            </label>
            <details v-if="s.match.custom" class="setup-details"><summary>自定义 BP 顺序 <span>{{ describeBpRule(form.bpRule) }}</span></summary>
              <BpRuleEditor
                v-model="form.bpRule"
                :disabled="disabled"
                :ban-count="banCount"
                :red-name="s.match.teams.a.name"
                :blue-name="s.match.teams.b.name"
                :hint="settingMessages.bpRule"
                @commit="immediate => scheduleSetting('bpRule', immediate)"
              />
            </details>

            <div class="setup-match-actions">
              <button type="button" :disabled="disabled || !hasMatchRecords" @click="openClearRecords">清空本场进度记录</button>
              <button type="button" class="operator-reset" :disabled="disabled" @click="openInitialize">存档并初始化新场</button>
              <button type="button" @click="diagnostics = true">查看维护详情</button>
            </div>
          </section>

          <section v-show="setupTab === 'game'" class="card setup-card">
            <div class="operator-section-head"><h3>游戏连接与自动跟随（均非阻塞）</h3><span class="setup-badge">{{ live?.sources?.tosu === 'simulated' ? '模拟信号' : 'tosu' }}</span></div>
            <div class="setup-game-box" role="status">
              <strong>{{ setupGameStatus }}</strong>
              <span v-if="setupRoom" class="muted-text">{{ setupRoom.teams.left }} vs {{ setupRoom.teams.right }}</span>
            </div>
            <label v-if="s.match.custom && live?.sources?.launcherTosu" class="operator-check">
              <input type="checkbox" :checked="autoForm.wsUrl === null" @change="autoForm.wsUrl = ($event.target as HTMLInputElement).checked ? null : ''; scheduleSetting('auto', true)">
              使用 Windows 启动器检测的本机 tosu
            </label>
            <label v-if="s.match.custom && (autoForm.wsUrl !== null || !live?.sources?.launcherTosu)">
              tosu WebSocket 地址
              <input :value="autoForm.wsUrl || ''" aria-label="tosu WebSocket 地址" maxlength="500" placeholder="ws://直播机地址:端口/websocket/v2" @input="autoForm.wsUrl = ($event.target as HTMLInputElement).value; scheduleSetting('auto')" @blur="dirtySettings.has('auto') && scheduleSetting('auto', true)">
              <span class="operator-hint">修改后重新连接；留空等待，保留自动化意图。</span>
            </label>
            <div class="switch-list" role="group" aria-label="自动跟随开关">
              <label v-for="option in followOptions" :key="option.key" class="switch-row">
                <div>
                  <strong>{{ option.label }}</strong>
                  <div class="muted-sub">{{ option.description }}</div>
                </div>
                <input v-model="autoForm[option.key]" type="checkbox" role="switch" :aria-label="option.label" @change="scheduleSetting('auto', true)">
              </label>
            </div>
            <p v-if="settingMessages.auto" class="operator-hint" role="status">{{ settingMessages.auto }}</p>
          </section>

          <section v-show="setupTab === 'obs'" class="card setup-card">
            <div class="operator-section-head"><h3>OBS 比赛场景与音频</h3><span class="setup-badge">{{ obsConnected ? '已连接' : '待连接' }}</span></div>
            <ObsSettings :obs="obs" embedded>
              <div class="setup-source-row">
                <label>游戏源比例<ControlSelect v-model="form.source" aria-label="游戏源比例" @change="scheduleSetting('source', true)"><option value="4x3">4:3</option><option value="16x9">16:9</option></ControlSelect><span class="operator-hint">{{ settingMessages.source }}</span></label>
              </div>
            </ObsSettings>
          </section>
        </div>

        <aside class="card setup-summary" aria-label="本场摘要">
          <div class="muted-sub">本场摘要</div>
          <div class="summary-title">{{ s.match.title || '尚未设置标题' }}</div>
          <div class="summary-versus"><strong class="team-a">{{ names.a }}</strong><span>vs</span><strong class="team-b">{{ names.b }}</strong></div>
          <div class="muted-sub">{{ stageSummary }}</div>
          <div class="summary-pills"><span class="pill">{{ s.match.mode }}</span><span class="pill">{{ s.match.source === '4x3' ? '4:3' : '16:9' }}</span><span class="pill">图池 {{ s.pool.length }} 张</span><span v-if="s.pool.length && snapshot?.live.beatmaps" class="pill">谱面准备 {{ snapshot.live.beatmaps.ready }}/{{ s.pool.length }}</span></div>
          <div class="setup-preview-frame">
            <iframe v-if="page === 'setup'" ref="setupPreview" src="/overlay" title="比赛配置 Overlay 预览" @load="sharePreview"></iframe>
          </div>
          <div v-if="setupAttention.length" class="setup-attention-box">
            <strong>待处理</strong>
            <ul><li v-for="item in setupAttention" :key="item">{{ item }}</li></ul>
          </div>
          <button type="button" class="btn-primary full-width" @click="page = 'live'">进入比赛现场 →</button>
        </aside>
      </div>

      <!-- 2. Main 2-Column Broadcast Desk -->
      <div v-else class="desk">
        <!-- Left Desk Main -->
        <div class="desk-main">
          <!-- Pinned Live Map & Quick Score Bar -->
          <section class="card live-bar" aria-label="本图实时计分与快捷操作">
            <div class="live-top">
              <div class="now-playing">
                <span class="mod-tag" :style="modColorStyle(liveMod)">{{ liveLabel }}</span>
                <span class="np-title" :title="liveTitle">{{ liveTitle }}</span>
                <span v-if="liveDifficulty" class="np-diff" :title="liveDifficulty">[{{ liveDifficulty }}]</span>
              </div>
              <div class="live-pills">
                <span v-if="s.warmup" class="pill ranking" title="热身模式下不会自动计胜，观众端隐藏系列比分">热身中 · 不自动计胜</span>
                <span class="pill" :class="ipcPill.cls">{{ ipcPill.label }}</span>
                <span v-if="s.ex.team" class="pill ex">EX 6路 · {{ names[s.ex.team] }}</span>
                <span v-if="ldcEnabled" class="pill ranking" :title="ldcCalc?.reason || 'LDC S2 V3.1 贡献计分'">
                  LDC V3.1 · {{ ldcCalc?.roundLabel || ldcRoundMeta.label }} {{ ldcCalc?.stageStar || ldcRoundMeta.star }}★ · {{ ldcCalc?.estimated === false ? '正式精度' : '预估（不自动判胜）' }}
                </span>
                <span v-if="isFmBoostActive" class="pill fm">FM EZ × {{ activeFmMultiplier }}</span>
                <label class="skip-toggle" :class="{ active: s.skipNextAutoAward }" title="仅跳过当前这一局的自动计胜，离开 Ranking 返回大厅后自动恢复">
                  <input type="checkbox" :checked="s.skipNextAutoAward" :disabled="disabled" @change="run('set-skip-auto-award', { skip: ($event.target as HTMLInputElement).checked })">
                  本局不自动计胜
                </label>
              </div>
            </div>

            <div class="live-score-row">
              <button type="button" class="quick-win a" :disabled="disabled" @click="quickRecordWin('a')">记红胜</button>
              <div class="live-meter">
                <div class="live-nums" :class="{ 'is-idle': !roomScores }">
                  <template v-if="roomScores">
                    <span class="live-num a">{{ liveScoreBar.aStr }}</span>
                    <span class="live-diff">{{ liveScoreBar.diffText }}</span>
                    <span class="live-num b">{{ liveScoreBar.bStr }}</span>
                  </template>
                  <span v-else class="live-diff">{{ liveScoreBar.diffText }}</span>
                </div>
                <div class="lead-track">
                  <div class="lead-fill" :style="liveScoreBar.fillStyle"></div>
                  <div class="lead-center"></div>
                </div>
              </div>
              <button type="button" class="quick-win b" :disabled="disabled" @click="quickRecordWin('b')">记蓝胜</button>
            </div>

            <div v-if="drawAllowed" class="draw-row">
              <button type="button" class="btn-xs" :disabled="disabled" @click="quickRecordWin(null)">记录本图平局（表演赛）</button>
            </div>

            <div v-if="ldcEnabled && ldcCalc?.lineupIssues?.length" class="ldc-live-warn" role="status">
              <strong>核对提示：</strong>{{ ldcCalc.lineupIssues.join('；') }}
            </div>

            <div v-if="ldcEnabled && ldcCalc && (ldcCalc.players?.length ?? 0) > 0" class="ldc-live-breakdown" data-ldc-live-breakdown>
              <div class="ldc-live-breakdown-head">
                <span>
                  LDC 个人贡献明细{{ ldcCalc.locked ? '（本图已锁参）' : '' }}{{ ldcCalc.estimated ? ' · 预估' : '' }}
                </span>
                <span v-if="ldcCalc.rawTotalScore.left !== null && ldcCalc.rawTotalScore.right !== null" class="ldc-raw-compare">
                  原生房间总分：{{ fmtCommaNum(ldcCalc.rawTotalScore.left) }} : {{ fmtCommaNum(ldcCalc.rawTotalScore.right) }}
                </span>
              </div>
              <div class="ldc-live-sides">
                <div v-for="side in (['left', 'right'] as const)" :key="side" class="ldc-live-side" :class="side === 'left' ? 'a' : 'b'">
                  <div class="ldc-live-side-head">
                    <strong>{{ side === 'left' ? names.a : names.b }}</strong>
                    <span class="mono">{{ ldcCalc.totalScore[side] !== null ? fmtCommaNum(ldcCalc.totalScore[side]) : '待核对' }}</span>
                  </div>
                  <div v-for="p in ldcPlayersOf(side)" :key="`${p.ipcId}-${p.osuId}`" class="ldc-live-player">
                    <span class="ldc-lp-slot mono">{{ side === 'left' ? 'A' : 'B' }}{{ p.ipcId != null ? (p.ipcId % 4) + 1 : '?' }}</span>
                    <span class="ldc-lp-name" :title="`UID ${p.osuId}`">{{ p.name || p.osuId }}</span>
                    <span v-if="p.tier" class="ldc-lp-tier">T{{ p.tier }}</span>
                    <span v-if="p.multiplier != null" class="ldc-lp-mult mono" title="基础倍率">{{ p.multiplier.toFixed(6) }}×</span>
                    <span class="ldc-lp-raw mono" :title="`去 Mod 原分 ${fmtCommaNum(p.unmoddedScore)} · 折算贡献 ${fmtCommaNum(p.baseContribution)}`">{{ p.mods }} {{ fmtCommaNum(p.rawScore) }}</span>
                    <strong class="ldc-lp-score mono" :class="{ warn: p.score === null }">{{ p.score !== null ? fmtCommaNum(p.score) : '待核对' }}</strong>
                    <span class="ldc-lp-zone" :data-zone="p.zone || p.scoreStatus">{{ ldcZoneLabel(p) }}</span>
                    <form v-if="liveIpc === 4 && ldcCalc.runId && p.canCorrect"
                      :key="JSON.stringify([ldcCalc.runId, p.rawScore, p.mods, p.refereeConfirmed])"
                      class="ldc-referee" @submit.prevent="setRefereeScore(p, $event)">
                      <template v-if="p.refereeConfirmed">
                        <span>裁判已补录 · 手动记胜</span>
                        <button type="button" :disabled="disabled" @click="setRefereeScore(p, null)">撤销补录</button>
                      </template>
                      <template v-else>
                        <input name="score" type="number" min="0" step="1" required :aria-label="p.name + ' 裁判原分'" placeholder="去 Mod 后原分" />
                        <button type="submit" :disabled="disabled">补录裁判原分</button>
                      </template>
                    </form>
                  </div>
                </div>
              </div>
            </div>

            <div v-if="latestResult" class="last-result-strip">
              <div class="last-result-info">
                <span>最近一局</span>
                <strong>{{ resultSummaryLabel(latestResult) }}</strong>
                <span :class="latestResult.winner === 'a' ? 'team-a' : latestResult.winner === 'b' ? 'team-b' : ''" class="winner-bold">
                  {{ latestResult.winner ? `${names[latestResult.winner]} 胜` : '平局' }}
                </span>
                <span v-if="latestResult.winner && !latestResult.counted" class="mini-tag break">未计入系列分</span>
                <span>({{ latestResult.source === 'tosu' ? '自动' : '人工' }}{{ latestResult.finalScore ? ` · ${formatScoreMargin(latestResult.finalScore)}` : '' }}{{ latestResult.exTeam ? ` · EX ${names[latestResult.exTeam]}` : '' }})</span>
              </div>
              <div class="last-result-actions">
                <template v-if="latestResult.winner">
                  <button type="button" class="btn-xs" :disabled="disabled" @click="run('update-map-result', { id: latestResult.id, winner: otherSide(latestResult.winner) })">
                    改{{ latestResult.winner === 'a' ? '蓝' : '红' }}胜
                  </button>
                </template>
                <template v-else>
                  <button type="button" class="btn-xs" :disabled="disabled" @click="run('update-map-result', { id: latestResult.id, winner: 'a' })">改红胜</button>
                  <button type="button" class="btn-xs" :disabled="disabled" @click="run('update-map-result', { id: latestResult.id, winner: 'b' })">改蓝胜</button>
                </template>
                <button v-if="latestResult.winner && drawAllowed" type="button" class="btn-xs" :disabled="disabled" @click="run('update-map-result', { id: latestResult.id, winner: null })">改平局</button>
                <button type="button" class="btn-xs btn-replay" :disabled="disabled" @click="removeResult(latestResult, true)">重赛本图</button>
                <span class="action-divider" aria-hidden="true"></span>
                <button type="button" class="btn-xs btn-danger-ghost" :disabled="disabled" :title="exEnabled ? '删除本局战报并退回对应 1 分与 EX' : '删除本局战报并退回对应 1 分'" @click="removeResult(latestResult)">删除本局战报</button>
              </div>
            </div>
          </section>

          <!-- Conditional Floating Pause Panel -->
          <section v-if="s.paused" class="context-panel pause" aria-label="暂停控制">
            <div class="context-group">
              <strong>{{ pauseDisplayLabel }}</strong>
              <button type="button" class="btn-xs" :class="{ 'btn-primary': s.pauseType === 'technical' }" :disabled="disabled" @click="changePauseKind('technical')">技术暂停</button>
              <button type="button" class="btn-xs" :class="{ 'btn-primary': s.pauseType === 'tactical' && s.pauseTeam === 'a' }" :disabled="disabled" @click="changePauseKind('tactical', 'a')">红队战术</button>
              <button type="button" class="btn-xs" :class="{ 'btn-primary': s.pauseType === 'tactical' && s.pauseTeam === 'b' }" :disabled="disabled" @click="changePauseKind('tactical', 'b')">蓝队战术</button>
              <button type="button" class="btn-xs" :class="{ 'btn-primary': s.pauseType === 'normal' }" :disabled="disabled" @click="changePauseKind('normal')">普通暂停</button>
            </div>
            <div class="context-group">
              <button v-if="s.scene !== 'pause'" type="button" class="btn-xs" :disabled="disabled" @click="changePauseKind(s.pauseType, s.pauseTeam)">返回暂停画面</button>
              <span v-if="pauseTimer" class="pause-clock-badge">{{ pauseClockLabel }}</span>
              <button type="button" class="btn-xs" :disabled="disabled || s.scene !== 'pause'" @click="run('pause-timer', { seconds: 180 })">{{ pauseTimer ? '重置 3:00' : '开始 3:00 倒计时' }}</button>
              <button v-if="pauseTimer" type="button" class="btn-xs" :disabled="disabled || s.scene !== 'pause'" @click="run('pause-timer', { clear: true })">清零</button>
              <button type="button" class="btn-xs" :disabled="disabled || s.scene !== 'pause' || !!resumeAt || !s.returnScene" @click="run('resume-soon')">
                {{ resumeAt ? `即将开始 (${resumeRemainingSeconds}s)` : '10 秒即将开始' }}
              </button>
              <button type="button" class="btn-xs btn-primary" :disabled="disabled || !s.returnScene" @click="run('resume')">
                立即返回 {{ sceneLabels[s.returnScene as Scene] || '原画面' }}
              </button>
            </div>
          </section>

          <!-- Conditional Floating Winner Panel -->
          <section v-if="isSeriesComplete || s.scene === 'victory' || s.winnerConfirmed" class="context-panel winner" aria-label="终局胜方控制">
            <div class="context-group">
              <strong class="gold-text">
                <template v-if="s.winnerConfirmed && s.winner">已确认胜方：{{ names[s.winner] }}{{ s.winnerForced ? '（强制确认）' : '' }}</template>
                <template v-else-if="s.winnerConfirmed && s.winner === null">已确认：表演赛平局</template>
                <template v-else-if="seriesLeader">已达终局：{{ names[seriesLeader] }} 领先（{{ series.a }} : {{ series.b }}）</template>
                <template v-else-if="exhibitionProgress?.draw">已达终局：表演赛平局（{{ series.a }} : {{ series.b }}）</template>
                <template v-else>Winner 画面（胜方待确认）</template>
              </strong>
            </div>
            <div class="context-group">
              <button v-if="seriesLeader && !(s.winnerConfirmed && s.winner === seriesLeader)" type="button" class="btn-xs btn-gold" :disabled="disabled" @click="run('winner', { team: seriesLeader })">
                确认展示 {{ names[seriesLeader] }} Winner →
              </button>
              <button v-else-if="exhibitionProgress?.draw && !s.winnerConfirmed" type="button" class="btn-xs btn-gold" :disabled="disabled" @click="run('winner', { team: null })">
                确认展示表演赛平局 →
              </button>
              <button type="button" class="btn-xs" :disabled="disabled" @click="openInitialize">存档并准备下一场</button>
            </div>
          </section>

          <!-- 3-Tab Backend Workspace Card -->
          <section class="card workspace-card">
            <div class="ws-tabs">
              <div class="ws-tab-list" role="tablist" aria-label="后台工作区">
                <button id="ws-tab-pool" type="button" role="tab" aria-controls="ws-tabpanel" :aria-selected="workTab === 'pool'" :class="{ active: workTab === 'pool' }" @click="workTab = 'pool'">图池 BP</button>
                <button id="ws-tab-opening" type="button" role="tab" aria-controls="ws-tabpanel" :aria-selected="workTab === 'opening'" :class="{ active: workTab === 'opening' }" @click="workTab = 'opening'">开场 / Roll</button>
                <button id="ws-tab-recap" type="button" role="tab" aria-controls="ws-tabpanel" :aria-selected="workTab === 'recap'" :class="{ active: workTab === 'recap' }" @click="workTab = 'recap'">逐图战报 ({{ s.mapResults.length }})</button>
              </div>
              <span class="ws-tab-note">切换后台标签不影响观众画面</span>
            </div>

            <div id="ws-tabpanel" class="ws-body" role="tabpanel" :aria-labelledby="`ws-tab-${workTab}`">
              <!-- Tab 1: Mappool BP -->
              <template v-if="workTab === 'pool'">
                <div class="brush-bar">
                  <div class="brushes" role="group" aria-label="图池动作刷">
                    <button v-if="!exhibition && banCount > 0" type="button" class="brush a-ban" :class="{ active: isBrush('ban', 'a') }" @click="setBrush('ban', 'a')">
                      <span v-if="isRecommended('ban', 'a')" class="rec-dot"></span>红 Ban
                    </button>
                    <button v-if="!exhibition && banCount > 0" type="button" class="brush b-ban" :class="{ active: isBrush('ban', 'b') }" @click="setBrush('ban', 'b')">
                      <span v-if="isRecommended('ban', 'b')" class="rec-dot"></span>蓝 Ban
                    </button>
                    <button type="button" class="brush a-pick" :class="{ active: isBrush('pick', 'a') }" @click="setBrush('pick', 'a')">
                      <span v-if="isRecommended('pick', 'a')" class="rec-dot"></span>红 Pick
                    </button>
                    <button type="button" class="brush b-pick" :class="{ active: isBrush('pick', 'b') }" @click="setBrush('pick', 'b')">
                      <span v-if="isRecommended('pick', 'b')" class="rec-dot"></span>蓝 Pick
                    </button>
                    <button type="button" class="brush clear" :class="{ active: isBrush('clear', null) }" @click="setBrush('clear', null)">清除</button>
                  </div>
                  <div class="brush-meta">
                    <span class="pill" :class="{ live: s.auto.bp }">自动 BP {{ s.auto.bp ? '开' : '关' }}</span>
                    <span v-if="tiebreakerScore" class="pill ranking">已达决胜分 · TB</span>
                    <template v-else-if="recommendedAction">
                      <span class="pill">顺位：{{ names[recommendedAction.team] }} {{ recommendedAction.kind === 'ban' ? `Ban ${recommendedAction.slot! + 1}` : 'Pick' }}</span>
                      <button v-if="recommendedAction.kind === 'pick'" type="button" class="btn-xs" :disabled="disabled"
                        title="若因断电、重启或跳步导致当前选图方相反，点击一键切换红蓝顺位"
                        @click="flipRecommendedPick()">换{{ recommendedAction.team === 'a' ? '蓝' : '红' }}方选</button>
                    </template>
                    <span v-else class="pill muted-pill" title="未设置 Roll 先手，选左侧画笔直接标 Ban / Pick">自由选图 · 未设先手</span>
                  </div>
                </div>

                <div v-if="!exhibition && banCount > 0" class="ban-strip">
                  <div v-for="team in (['a', 'b'] as const)" :key="team" class="ban-team-box" :class="team">
                    <span>{{ team === 'a' ? '红 Ban' : '蓝 Ban' }}</span>
                    <button v-for="slot in banSlots" :key="slot" type="button" class="ban-slot" :class="{ filled: !!s.bans[team][slot], 'empty-ban': !s.bans[team][slot] && s.emptyBans[team][slot] }" :disabled="disabled" title="点击清空或切换空 Ban" @click="toggleBanSlot(team, slot)">
                      <span>{{ s.bans[team][slot] ? (entry(s.bans[team][slot])?.label || s.bans[team][slot]) : s.emptyBans[team][slot] ? '空 Ban' : `Ban ${slot + 1}` }}</span>
                      <small>{{ s.bans[team][slot] || s.emptyBans[team][slot] ? '×' : '+' }}</small>
                    </button>
                  </div>
                </div>

                <div v-if="poolGroups.length" class="pool-groups">
                  <div v-for="group in poolGroups" :key="group.mod" class="pool-group">
                    <div class="group-mod" :style="modColorStyle(group.mod)">{{ group.mod }}</div>
                    <div class="pool-cards">
                      <div v-for="m in group.entries" :key="m.id" class="map-card" :class="[
                        cardStatus(m.id).kind === 'picked' ? `picked-${cardStatus(m.id).team}` : '',
                        cardStatus(m.id).kind === 'banned' ? `banned banned-${cardStatus(m.id).team}` : '',
                        cardStatus(m.id).kind === 'won' ? `won ${cardStatus(m.id).team ? `won-${cardStatus(m.id).team}` : ''}` : '',
                        isRoomOrActiveCard(m) ? 'active-room' : '',
                      ]" role="button" tabindex="0" :aria-label="`${m.label} ${m.title || ''}${cardStatus(m.id).kind === 'banned' ? (cardStatus(m.id).team === 'a' ? '，红队已 Ban' : '，蓝队已 Ban') : ''}`" :title="`${m.label} · ${m.title}${m.difficulty ? ` [${m.difficulty}]` : ''}${cardStatus(m.id).kind === 'banned' ? (cardStatus(m.id).team === 'a' ? '（红队 Ban）' : '（蓝队 Ban）') : ''}`" @click="clickPoolCard(m)" :aria-disabled="disabled || undefined" @keydown.self.enter.prevent="clickPoolCard(m)" @keydown.self.space.prevent="clickPoolCard(m)" @contextmenu="openCardMenu($event, m.id)">
                        <span class="slot" :style="modColorStyle(m.mod)">{{ m.label }}</span>
                        <span class="title">{{ m.title || `谱面 ${m.beatmapId}` }}</span>
                        <div class="card-right">
                          <span v-if="cardStatus(m.id).chip" class="state-chip">{{ cardStatus(m.id).chip }}</span>
                          <button type="button" class="card-more" :aria-label="`${m.label} 更多操作`" title="更多操作" :disabled="disabled" @click.stop="openCardMenu($event, m.id)" @keydown.enter.stop @keydown.space.stop>···</button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                <div v-else class="empty-pool-box">
                  <span>本场尚未加载图池。</span>
                  <button type="button" class="btn-xs btn-primary" @click="openSetupTab('match')">前往比赛配置载入图池 →</button>
                </div>
              </template>

              <!-- Tab 2: Opening & Roll -->
              <template v-else-if="workTab === 'opening'">
                <div class="two-col">
                  <div class="sub-card a">
                    <div class="check-row">
                      <strong class="team-a">{{ names.a }}</strong>
                      <span class="pill">{{ teamPresence('a').inRoom }}/{{ teamPresence('a').total }} 在房</span>
                    </div>
                    <label class="check-label">
                      <input type="checkbox" :checked="s.ready.a" :disabled="disabled" @change="run('ready', { team: 'a', ready: ($event.target as HTMLInputElement).checked })">
                      已就绪（等待页显示）
                    </label>
                    <label class="field">Roll 点数
                      <input v-model="rollForm.a" type="number" min="0" step="1" @input="scheduleSetting('roll-a')" @blur="dirtySettings.has('roll-a') && scheduleSetting('roll-a', true)">
                    </label>
                  </div>
                  <div class="sub-card b">
                    <div class="check-row">
                      <strong class="team-b">{{ names.b }}</strong>
                      <span class="pill">{{ teamPresence('b').inRoom }}/{{ teamPresence('b').total }} 在房</span>
                    </div>
                    <label class="check-label">
                      <input type="checkbox" :checked="s.ready.b" :disabled="disabled" @change="run('ready', { team: 'b', ready: ($event.target as HTMLInputElement).checked })">
                      已就绪（等待页显示）
                    </label>
                    <label class="field">Roll 点数
                      <input v-model="rollForm.b" type="number" min="0" step="1" @input="scheduleSetting('roll-b')" @blur="dirtySettings.has('roll-b') && scheduleSetting('roll-b', true)">
                    </label>
                  </div>
                </div>

                <div :class="exhibition ? 'two-col' : 'three-col'">
                  <div class="sub-card">
                    <span class="field">Roll 胜方</span>
                    <div class="pill-group">
                      <button type="button" :class="{ 'active-a': s.roll.winner === 'a' }" :disabled="disabled" @click="run('set-roll', { winner: 'a' })">红方</button>
                      <button type="button" :class="{ 'active-none': s.roll.winner === null }" :disabled="disabled" @click="run('set-roll', { winner: null })">未定</button>
                      <button type="button" :class="{ 'active-b': s.roll.winner === 'b' }" :disabled="disabled" @click="run('set-roll', { winner: 'b' })">蓝方</button>
                    </div>
                  </div>
                  <div v-if="!exhibition" class="sub-card">
                    <span class="field">先 Ban</span>
                    <div class="pill-group">
                      <button type="button" :class="{ 'active-a': s.roll.banFirst === 'a' }" :disabled="disabled" @click="run('set-roll', { banFirst: 'a' })">红方</button>
                      <button type="button" :class="{ 'active-none': s.roll.banFirst === null }" :disabled="disabled" @click="run('set-roll', { banFirst: null })">未定</button>
                      <button type="button" :class="{ 'active-b': s.roll.banFirst === 'b' }" :disabled="disabled" @click="run('set-roll', { banFirst: 'b' })">蓝方</button>
                    </div>
                  </div>
                  <div class="sub-card">
                    <span class="field">先 Pick</span>
                    <div class="pill-group">
                      <button type="button" :class="{ 'active-a': s.roll.pickFirst === 'a' }" :disabled="disabled" @click="run('set-roll', { pickFirst: 'a' })">红方</button>
                      <button type="button" :class="{ 'active-none': s.roll.pickFirst === null }" :disabled="disabled" @click="run('set-roll', { pickFirst: null })">未定</button>
                      <button type="button" :class="{ 'active-b': s.roll.pickFirst === 'b' }" :disabled="disabled" @click="run('set-roll', { pickFirst: 'b' })">蓝方</button>
                    </div>
                  </div>
                </div>

                <div class="opening-footer">
                  <button type="button" class="btn-xs" @click="openSetupTab('match')">核对队伍名单</button>
                  <button type="button" class="btn-xs btn-primary" :disabled="disabled" @click="workTab = 'pool'; display('mappool')">进入图池 / BP →</button>
                </div>
              </template>

              <!-- Tab 3: Match Recap & Forfeit Winner -->
              <template v-else>
                <div class="recap-list">
                  <template v-if="s.mapResults.length">
                    <div v-for="(r, idx) in s.mapResults" :key="r.id" class="recap-row">
                      <span class="recap-idx">#{{ idx + 1 }}</span>
                      <span class="mod-tag" :style="modColorStyle(r.mod || 'NM')">{{ recapBadge(r) }}</span>
                      <div class="recap-meta">
                        <div class="recap-title">{{ r.title || r.label || '未知谱面' }}</div>
                        <div class="recap-tags">
                          <span class="mini-tag">{{ r.mod === 'TB' ? '决胜图 TB' : r.pickedBy ? `${r.pickedBy === 'a' ? '红' : '蓝'} Pick` : 'Pick 未知' }}</span>
                          <span v-if="r.pickedBy && r.winner && r.pickedBy !== r.winner" class="mini-tag break">破发</span>
                          <span v-if="r.winner && !r.counted" class="mini-tag break">未计入系列分</span>
                          <span v-if="r.exTeam" class="mini-tag ex">{{ r.exTeam === 'a' ? '红' : '蓝' }} EX</span>
                          <span v-if="r.scoreCalculation?.rule === 'ldc-s2-v3.1'" class="mini-tag ldc">
                            LDC {{ r.scoreCalculation.roundLabel }} {{ r.scoreCalculation.stageStar }}★{{ r.scoreCalculation.estimated ? ' · 预估' : '' }}
                          </span>
                          <span v-if="r.finalScore" class="mini-tag">{{ formatScoreMargin(r.finalScore) }}</span>
                          <span class="mini-tag">{{ r.source === 'tosu' ? '自动' : '人工' }}</span>
                        </div>
                      </div>
                      <div class="recap-win-btns">
                        <button type="button" :class="{ 'on-a': r.winner === 'a' }" :disabled="disabled" @click="run('update-map-result', { id: r.id, winner: 'a' })">红胜</button>
                        <button type="button" :class="{ 'on-b': r.winner === 'b' }" :disabled="disabled" @click="run('update-map-result', { id: r.id, winner: 'b' })">蓝胜</button>
                        <button v-if="drawAllowed" type="button" :class="{ 'on-draw': r.winner === null }" :disabled="disabled" @click="run('update-map-result', { id: r.id, winner: null })">平局</button>
                      </div>
                      <button type="button" class="btn-xs btn-danger-ghost" :disabled="disabled" :title="exEnabled ? '删除战报并退回对应 1 分与 EX' : '删除战报并退回对应 1 分'" @click="removeResult(r)">删除本局战报</button>
                    </div>
                  </template>
                  <div v-else class="recap-empty">尚无逐图战报，打完一图后自动记录，或点上方「记红胜 / 记蓝胜」。</div>
                </div>

                <div class="recap-footer">
                  <span class="muted-sub">弃赛 / 特殊情况提前结束：</span>
                  <div class="context-group">
                    <button type="button" class="btn-xs" :disabled="disabled" @click="forceWinner('a')">直接判红方 Winner</button>
                    <button type="button" class="btn-xs" :disabled="disabled" @click="forceWinner('b')">直接判蓝方 Winner</button>
                  </div>
                </div>

                <details class="history-drawer">
                  <summary>操作记录（最近 {{ Math.min(s.history.length, 40) }} 条）</summary>
                  <ol class="operator-history">
                    <li v-for="item in [...s.history].reverse().slice(0, 40)" :key="item.id">
                      <time>{{ operationTime(item.at) }}</time>
                      <span>{{ item.message }}</span>
                      <b>{{ item.source === 'tosu' ? '自动' : '人工' }}</b>
                    </li>
                    <li v-if="!s.history.length">尚无操作记录</li>
                  </ol>
                </details>
              </template>
            </div>
          </section>
        </div>

        <!-- Right Sticky Broadcast Rail -->
        <aside class="desk-rail">
          <!-- Preview & Scene Switcher -->
          <section class="card rail-preview-card">
            <div class="rail-head">
              <span class="rail-title">{{ obsConnected ? 'OBS 节目画面' : 'Overlay 预览' }}</span>
              <div class="rail-badges">
                <span v-if="s.warmup" class="pill ranking">热身</span>
                <span v-if="s.paused" class="pill ex">已暂停</span>
                <span v-if="s.sceneOverride && !s.paused" class="pill">手动保持</span>
                <span class="pill" :class="connection === 'synced' ? 'live' : ''">
                  {{ obsConnected ? (obs.state?.program || '实时同步') : sceneLabels[s.scene as Scene] }}
                </span>
                <button type="button" class="btn-zoom" title="放大查看 16:9 观众画面" @click="openZoomPreview">放大</button>
              </div>
            </div>

            <div ref="programArea" class="program-media">
              <div v-if="obsConnected" class="operator-program-frame">
                <img v-if="programImage" :key="obs.state?.programRevision" :src="programImage" :alt="`OBS 节目场景 · ${obs.state?.program}`">
                <span v-else>{{ programMessage }}</span>
              </div>
              <iframe v-else ref="preview" src="/overlay" title="Overlay 预览" @load="sharePreview"></iframe>
            </div>

            <div class="obs-status-row">
              <span v-if="obsConnected" class="obs-meta-inline">
                <span>{{ streamLabel }}</span> · <span>{{ recordLabel }}</span>
                <button v-if="obs.canReturn" type="button" class="btn-xs" :disabled="!!obs.pending" @click="obs.act('return')">切回比赛布局</button>
              </span>
              <span v-else class="muted-sub">{{ obs.state?.enabled ? obs.status : '本机直连预览' }}</span>
              <span class="shortcut-hint">Alt+1 ~ Alt+5</span>
            </div>

            <div class="scene-grid" role="group" aria-label="观众画面切换">
              <button v-for="([sc, lb, k]) in scenes" :key="sc" type="button" class="scene-btn" :class="{ active: s.scene === sc, 'winner-ready': sc === 'victory' && winnerSceneReady }" :title="sc === 'victory' ? winnerSceneTitle : undefined" :disabled="disabled" :aria-pressed="s.scene === sc" @click="display(sc)">
                <kbd>Alt+{{ k }}</kbd>
                <span>{{ lb }}</span>
              </button>
            </div>
          </section>

          <!-- EX Quick Card -->
          <section v-if="exEnabled" class="card ex-card" aria-label="本图 EX 控制">
            <div class="rail-head ex-head">
              <span class="rail-title">本图 EX（随时可切）</span>
              <span class="muted-sub">{{ exIsTb ? 'TB 禁开 EX' : '出赛果自动 −1 · 回大厅复位' }}</span>
            </div>
            <div class="ex-modes" role="group" aria-label="本图 EX 开启方">
              <button type="button" :class="{ 'active-off': !s.ex.team }" :aria-pressed="!s.ex.team" :disabled="disabled" @click="setExTeam(null)">关闭</button>
              <button type="button" :class="{ 'active-a': s.ex.team === 'a' }" :aria-pressed="s.ex.team === 'a'" :disabled="disabled || exUnavailable('a')" @click="setExTeam('a')">红开 EX</button>
              <button type="button" :class="{ 'active-b': s.ex.team === 'b' }" :aria-pressed="s.ex.team === 'b'" :disabled="disabled || exUnavailable('b')" @click="setExTeam('b')">蓝开 EX</button>
            </div>
            <div class="ex-counts" role="group" aria-label="EX 剩余次数">
              <div class="ex-count-box">
                <span class="team-a">红剩余</span>
                <div class="mini-step">
                  <button type="button" aria-label="红队 EX 次数减一" :disabled="disabled || s.ex.remaining.a <= 0" @click="adjustExCount('a', -1)">−</button>
                  <b>{{ s.ex.remaining.a }}</b>
                  <button type="button" aria-label="红队 EX 次数加一" :disabled="disabled || s.ex.remaining.a >= 2" @click="adjustExCount('a', 1)">+</button>
                </div>
              </div>
              <div class="ex-count-box">
                <span class="team-b">蓝剩余</span>
                <div class="mini-step">
                  <button type="button" aria-label="蓝队 EX 次数减一" :disabled="disabled || s.ex.remaining.b <= 0" @click="adjustExCount('b', -1)">−</button>
                  <b>{{ s.ex.remaining.b }}</b>
                  <button type="button" aria-label="蓝队 EX 次数加一" :disabled="disabled || s.ex.remaining.b >= 2" @click="adjustExCount('b', 1)">+</button>
                </div>
              </div>
            </div>
          </section>

          <!-- OBS Recording Card -->
          <section class="card rec-card">
            <ObsRecording :obs="obs" :match-id="s.id" />
          </section>
        </aside>
      </div>
    </template>

    <!-- Card Context Popover -->
    <div v-if="cardPopover && popoverEntry" class="popover" :style="{ left: `${cardPopover.x}px`, top: `${cardPopover.y}px` }" role="menu" @click.stop>
      <div class="popover-head">{{ popoverEntry.label }} · {{ popoverEntry.title || popoverEntry.beatmapId }}</div>
      <div class="popover-grid">
        <button type="button" :disabled="disabled" @click="quickRecordWin('a', popoverEntry.id)">记红胜</button>
        <button type="button" :disabled="disabled" @click="quickRecordWin('b', popoverEntry.id)">记蓝胜</button>
        <template v-if="popoverEntry.mod !== 'TB'">
          <button type="button" :disabled="disabled" @click="popoverPoolAction(popoverEntry.id, 'pick', 'a')">红 Pick</button>
          <button type="button" :disabled="disabled" @click="popoverPoolAction(popoverEntry.id, 'pick', 'b')">蓝 Pick</button>
          <button v-if="!exhibition && banCount > 0" type="button" :disabled="disabled" @click="popoverPoolAction(popoverEntry.id, 'ban', 'a')">红 Ban</button>
          <button v-if="!exhibition && banCount > 0" type="button" :disabled="disabled" @click="popoverPoolAction(popoverEntry.id, 'ban', 'b')">蓝 Ban</button>
        </template>
      </div>
      <button v-if="drawAllowed" type="button" :disabled="disabled" @click="quickRecordWin(null, popoverEntry.id)">记录该图平局</button>
      <button type="button" :disabled="disabled" @click="clearCardCompletely(popoverEntry.id); cardPopover = null">清除该图全部状态</button>
    </div>

    <!-- Pause Type Picker Popover -->
    <div v-if="pausePicker && s" class="popover pause-picker" :style="{ left: `${pausePicker.x}px`, top: `${pausePicker.y}px` }" role="menu" @click.stop>
      <div class="popover-head"><span>选择暂停类型后切屏</span><span class="popover-sub">避免误闪画面</span></div>
      <button type="button" class="pause-opt tech" :disabled="disabled" @click="startPause('technical')">
        <strong>技术暂停</strong>
        <small>设备 / 网络 / 观战处理，不计入队伍战术暂停</small>
      </button>
      <div class="popover-grid">
        <button type="button" class="pause-opt tac-a" :disabled="disabled" @click="startPause('tactical', 'a')">
          <strong class="team-a">红队战术暂停</strong>
          <small>{{ names.a }}</small>
        </button>
        <button type="button" class="pause-opt tac-b" :disabled="disabled" @click="startPause('tactical', 'b')">
          <strong class="team-b">蓝队战术暂停</strong>
          <small>{{ names.b }}</small>
        </button>
      </div>
      <button type="button" class="pause-opt norm" :disabled="disabled" @click="startPause('normal')">
        <strong>普通暂停 / 休息</strong>
        <small>常规中场或赛间等待</small>
      </button>
      <div class="pause-preset-row">
        <label><input v-model="pauseAutoTimer" type="checkbox">战术暂停自动启动 3:00 倒计时</label>
      </div>
    </div>

    <!-- Floating Toast -->
    <div class="toast" :class="{ show: feedbackVisible && !!feedback, undo: feedbackKind === 'undo' }" role="status" aria-live="polite">{{ feedback }}</div>

    <!-- Dialogs -->
    <dialog ref="actionDialog" class="operator-initialize-dialog" aria-labelledby="action-title" aria-describedby="action-description" @cancel.prevent="dismissAction">
      <form v-if="pendingAction" @submit.prevent="confirmAction">
        <h2 id="action-title">确认{{ pendingAction.label }}？</h2>
        <p id="action-description">{{ pendingAction.message }}</p>
        <div class="operator-initialize-actions">
          <button type="button" autofocus @click="dismissAction">取消</button>
          <button type="submit" class="operator-reset" :disabled="disabled">确认{{ pendingAction.label }}</button>
        </div>
      </form>
    </dialog>

    <dialog ref="startupDialog" class="operator-initialize-dialog desk-startup" aria-labelledby="startup-title" @cancel.prevent>
      <h2 id="startup-title">继续上次的比赛？</h2>
      <p>上次保存的对阵</p>
      <strong>{{ s?.match.teams.a.name }}　{{ series.a }} : {{ series.b }}　{{ s?.match.teams.b.name }}</strong>
      <button type="button" class="operator-primary" autofocus :disabled="disabled" @click="chooseStartup(false)">
        继续上场比赛<small>沿用队伍、图池、比分和禁选进度</small>
      </button>
      <button type="button" :disabled="disabled" @click="chooseStartup(true)">
        存档并开始新比赛<small>保存上一场，从零比分重新设置队伍和图池</small>
      </button>
      <p v-if="connection !== 'synced'" role="status">正在连接比赛服务…</p>
      <p v-if="error" role="alert">{{ error }}</p>
    </dialog>

    <dialog ref="initializeDialog" class="operator-initialize-dialog" aria-labelledby="initialize-title" aria-describedby="initialize-description" @cancel="initializeError = ''">
      <form @submit.prevent="initializeMatch">
        <h2 id="initialize-title">初始化本场比赛？</h2>
        <p id="initialize-description">队伍、名单、图池、Roll、Ban/Pick、比分和比赛进度都会清空。未跟踪的赛果不会补记。</p>
        <label v-if="canKeepRoomBinding" class="operator-check"><input v-model="keepRoomBinding" type="checkbox">保留当前房间连接与自动跟随设置（{{ s?.auto.left }} / {{ s?.auto.right }}）</label>
        <p>{{ keepRoomBinding ? '中途重新开始时，保留自动跟随设置。' : '同时重置自动跟随设置；房间队名仍会从 tosu 自动读取。' }}</p>
        <p>当前比赛会先存档。误操作可用“撤销”恢复。</p>
        <div class="operator-initialize-actions"><button type="button" autofocus @click="initializeDialog?.close()">取消</button><button type="submit" class="operator-reset" :disabled="disabled">清空并重新设置</button></div>
        <p class="operator-initialize-error" role="alert">{{ initializeError }}</p>
      </form>
    </dialog>

    <dialog ref="clearRecordsDialog" class="operator-initialize-dialog" aria-labelledby="clear-records-title" aria-describedby="clear-records-description" @cancel="clearRecordsError = ''">
      <form @submit.prevent="clearAllRecords">
        <h2 id="clear-records-title">清空本场进度记录？</h2>
        <p id="clear-records-description">Roll、Ban/Pick、逐图战报、系列比分{{ exEnabled ? '、EX' : '' }}、暂停与画面覆盖都会清空，回到开场等待。</p>
        <p><strong>保留</strong>本场队伍、名单、图池、标题、阶段、人数、比例和自动跟随设置。</p>
        <div class="operator-initialize-actions"><button type="button" autofocus @click="clearRecordsDialog?.close()">取消</button><button type="submit" class="operator-reset" :disabled="disabled">确认清空</button></div>
        <p class="operator-initialize-error" role="alert">{{ clearRecordsError }}</p>
      </form>
    </dialog>

    <dialog ref="zoomDialog" class="preview-zoom-dialog" aria-label="放大预览观众画面" @close="zoomOpen = false" @click="$event.target === zoomDialog && closeZoomPreview()">
      <div class="preview-zoom-head">
        <strong>{{ obsConnected ? `OBS 节目画面 · ${obs.state?.program || ''}` : `Overlay 实时预览 · ${s ? sceneLabels[s.scene as Scene] : ''}` }}</strong>
        <button type="button" class="btn-xs" @click="closeZoomPreview">关闭 (Esc)</button>
      </div>
      <div v-if="zoomOpen" class="preview-zoom-body">
        <div v-if="obsConnected" class="operator-program-frame">
          <img v-if="programImage" :key="obs.state?.programRevision" :src="programImage" :alt="`OBS 节目场景 · ${obs.state?.program}`">
          <span v-else>{{ programMessage }}</span>
        </div>
        <iframe v-else ref="zoomPreview" src="/overlay" title="Overlay 放大预览" @load="sharePreview"></iframe>
      </div>
    </dialog>
  </main>
</template>
