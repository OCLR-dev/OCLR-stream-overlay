<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { matchFormat } from '../matchFormat';
import { useSession, type BpPhase, type PoolEntry, type Round } from '../session';
import { exhibitionFormat, sceneLabels, normalizeScene, stages, type Scene, type Team } from '../model';
import { operatorNextStep } from '../operatorHints';
import { resolveSceneDisplayCommand } from '../victoryDisplay';
import StreamingAccess from './StreamingAccess.vue';
import { CalendarCheck, Gamepad2, Monitor, Settings2, ArrowRight, ArrowUpRight, PanelsTopLeft, TriangleAlert, Wifi, WifiOff, ListFilter, Trophy } from '@lucide/vue';
import ObsSettings from './ObsSettings.vue';
import ObsRecording from './ObsRecording.vue';
import { useObsProgram } from '../obsProgram';
import { useObsControl } from '../obsControl';
import MapActionPopover from './MapActionPopover.vue';
import ControlSelect from './ControlSelect.vue';
import { poolDisplay, poolWinner } from '../poolDisplay';
import { modColorStyle } from '../modColors';
import { useMotionReady } from '../motion';
import { consoleNowPlaying, liveRoom, liveTeamScores } from '../liveScores';
import { formatRosterInput, parseRosterInput } from '../rosterInput';
import { formatTeamScore } from '../scoreFormat';
import '../control.css';

const { snapshot, connection, error, busy, command, presentationEpoch } = useSession();
const motionScope = computed(() => `${snapshot.value?.session.id}:${presentationEpoch.value}:${connection.value}`);
const motionReady = useMotionReady(motionScope);
const preview = ref<HTMLIFrameElement>();
const setupPreview = ref<HTMLIFrameElement>();
let previewHeartbeat: ReturnType<typeof setInterval>;
const sharePreview = () => {
  for (const frame of [preview.value, setupPreview.value]) frame?.contentWindow?.postMessage({ type: 'oclr-session-preview', snapshot: snapshot.value, connection: connection.value }, location.origin);
};
const previewReady = (event: MessageEvent) => {
  if (event.origin === location.origin && [preview.value?.contentWindow, setupPreview.value?.contentWindow].includes(event.source as Window) && event.data?.type === 'oclr-preview-ready') sharePreview();
};
watch([snapshot, connection], sharePreview, { flush: 'post' });
const s = computed(() => snapshot.value?.session);
const live = computed(() => snapshot.value?.live);
const catalog = computed(() => snapshot.value?.catalog);
const disabled = computed(() => busy.value || connection.value !== 'synced');
const round = computed(() => s.value?.rounds.find(r => r.id === s.value?.currentRoundId));
// Keep the last complete totals on screen while a Panic reload temporarily
// invalidates the room; fresh room scores replace them as soon as they arrive.
const lastRoomScores = ref<{ key: string; left: number; right: number } | null>(null);
const automaticPanicGap = computed(() => {
  const session = s.value;
  return connection.value === 'synced' && !!session?.incident && session.incident.source === 'tosu' &&
    session.incident.kind === 'unverified' && session.incident.roundId === session.currentRoundId;
});
const playingScores = computed(() => liveTeamScores(snapshot.value, connection.value));
const roomScores = computed(() => {
  const live = playingScores.value;
  if (live) return live;
  const session = s.value;
  if (automaticPanicGap.value && session && lastRoomScores.value?.key === `${session.id}:${session.currentRoundId || ''}`)
    return { left: lastRoomScores.value.left, right: lastRoomScores.value.right };
  return null;
});
watch([snapshot, connection, () => s.value?.scene], ([envelope, link, scene]) => {
  const scores = playingScores.value;
  if (link === 'synced' && normalizeScene(scene) === 'playing' && scores &&
    Number.isSafeInteger(scores.left) && scores.left! >= 0 && Number.isSafeInteger(scores.right) && scores.right! >= 0) {
    lastRoomScores.value = { key: envelope?.session ? `${envelope.session.id}:${envelope.session.currentRoundId || ''}` : '',
      left: scores.left!, right: scores.right! };
  } else if (link !== 'synced' || normalizeScene(scene) !== 'playing') {
    lastRoomScores.value = null;
  }
}, { immediate: true, flush: 'sync' });
const roomScoreHint = computed(() => {
  const room = liveRoom(snapshot.value, connection.value);
  const scoring = room && [3, 4].includes(room.ipcState ?? -1) ? room.competitionScore : null;
  if (scoring?.rule === 'ex-slots') {
    return scoring.reason || (scoring.fm ? 'EX 六路队分，已计入 FM 的 EZ 加成。' : 'EX 六路队分，空槽分数已排除。');
  }
  if (scoring?.rule === 'fm-ez-v1') {
    return scoring.reason || (room?.ipcState === 3
      ? 'FM 实时队分按已识别的 EZ 选手 1.5 倍计分。'
      : 'FM 结算队分已计入 EZ 选手 1.5 倍计分，显示队分不代表已计胜。');
  }
  return scoring?.reason || (roomScores.value ? '来自游戏房间，显示队分不代表已计胜。' : '等待房间队分，未知分数显示 —。');
});
const teamScore = (value: number | null | undefined) => formatTeamScore(value);
const entry = (id?: string | null) => s.value?.pool.find(e => e.id === id);
const nowPlaying = computed(() => {
  const current = round.value;
  const recordedMap = current && current.status !== 'void' && !s.value?.warmup ? entry(current.entryId) : null;
  return consoleNowPlaying(snapshot.value, connection.value, recordedMap);
});
const automaticTeamNames = computed(() => !!liveRoom(snapshot.value, connection.value));
const names = computed(() => ({ a: s.value?.match.teams.a.name || '左队', b: s.value?.match.teams.b.name || '右队' }));
const series = computed(() => s.value?.series || { a: 0, b: 0 });
// The countdown itself is owned by the local session service (an absolute
// deadline); the console only sends the operator's duration and ticks locally.
const pauseTimer = computed(() => s.value?.pauseTimer || null);
const pauseForm = reactive({ minutes: 3, seconds: 0 });
const pauseClockNow = ref(Date.now());
let pauseClockTimer: ReturnType<typeof setInterval> | undefined;
watch(() => pauseTimer.value?.endsAt, () => { pauseClockNow.value = Date.now(); });
const pauseRemainingSeconds = computed(() => {
  const timer = pauseTimer.value;
  if (!timer) return 0;
  return Math.ceil(Math.max(0, Math.min(timer.durationSeconds * 1000, timer.endsAt - pauseClockNow.value)) / 1000);
});
const pauseClockLabel = computed(() => `${String(Math.floor(pauseRemainingSeconds.value / 60)).padStart(2, '0')}:${String(pauseRemainingSeconds.value % 60).padStart(2, '0')}`);
const pauseInputValid = computed(() => {
  const minutes = Number(pauseForm.minutes); const seconds = Number(pauseForm.seconds);
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= 60 && Number.isInteger(seconds) && seconds >= 0 && seconds <= 59 && minutes * 60 + seconds >= 1;
});
const pauseTimerHint = computed(() => {
  if (!pauseTimer.value) return '输入分和秒后开始倒计时；倒计时不会自动返回画面。';
  return pauseRemainingSeconds.value > 0 ? `剩余 ${pauseClockLabel.value}；到 0 不会自动返回画面。` : '倒计时已结束；核对现场后手动返回画面。';
});
const startPauseTimer = () => {
  if (!pauseInputValid.value) { localError.value = '倒计时需在 1 秒到 60 分钟之间。'; return; }
  void run('pause-timer', { seconds: Math.trunc(Number(pauseForm.minutes)) * 60 + Math.trunc(Number(pauseForm.seconds)) });
};
const clearPauseTimer = () => { void run('pause-timer', { clear: true }); };
const resumeAt = computed(() => s.value?.resumeAt || null);
const resumeRemainingSeconds = computed(() => resumeAt.value
  ? Math.ceil(Math.max(0, Math.min(10000, resumeAt.value - pauseClockNow.value)) / 1000)
  : 0);
const startResumeSoon = () => { void run('resume-soon'); };
watch(resumeAt, () => { pauseClockNow.value = Date.now(); });
const tb = computed(() => s.value?.bp?.tiebreaker);
const tbEntries = computed(() => s.value?.pool.filter(e => e.mod === 'TB') || []);
const obs = useObsControl();
const tbButtonHint = computed(() => tbEntries.value.length > 1 ? '本场有多张 TB，请先在比赛配置确定唯一决胜图。' : tb.value?.reason || '先核对系列比分与赛制，再准备 TB。');
const roomReview = computed(() => connection.value === 'synced' ? snapshot.value?.roomReview : null);
const tbAlreadyPlayed = computed(() => roomReview.value?.kind === 'tb' && roomReview.value.stage !== 'ready');
const prepareTiebreaker = async (forReplay = false) => {
  if (!tb.value?.canPrepare || tbEntries.value.length !== 1) return;
  const entryId = tbEntries.value[0]!.id;
  if (await run('prepare-round', { entryId, tiebreaker: true, forReplay, ifCurrentRoundId: s.value?.currentRoundId })) {
    poolEntryId.value = '';
  }
};
const exhibition = computed(() => s.value?.match.exhibition);
const exhibitionProgress = computed(() => s.value?.exhibition);
const format = computed(() => matchFormat(s.value?.match));
const target = computed(() => s.value?.match.custom ? format.value.target : exhibitionProgress.value?.limit ?? (s.value?.match.stage === 'final' ? 7 : 6));
const stageSummary = computed(() => {
  if (s.value?.match.custom) return `${format.value.label} · ${format.value.format} · ${format.value.target ? `先赢 ${format.value.target} 图` : '先赢目标待配置'}`;
  const stage = s.value?.match.stage ?? 'group';
  if (stage === 'exhibition') return `表演赛 · ${exhibition.value?.roundName || ''} · ${exhibitionFormat(exhibition.value?.series)}`;
  const meta = stages[stage];
  return `${meta.label} · ${meta.format} · 先赢 ${meta.target} 图`;
});
const canShowWinner = (team: Team) => exhibitionProgress.value ? exhibitionProgress.value.winner === team : target.value > 0 && (s.value?.series[team] ?? 0) >= target.value;
const resultMayDraw = computed(() => exhibition.value?.tiedMapPolicy === 'count_as_draw' &&
  s.value?.rounds.find(r => r.id === resultRound.value)?.status === 'ranking');
const winnerPending = computed(() => s.value?.winnerPending || null);
const winnerRemainingSeconds = computed(() => winnerPending.value
  ? Math.ceil(Math.max(0, Math.min(5000, winnerPending.value.endsAt - pauseClockNow.value)) / 1000)
  : 0);
watch(() => winnerPending.value?.endsAt, () => { pauseClockNow.value = Date.now(); });
const recordingPrevious = computed(() => !!resultRound.value && resultRound.value !== s.value?.currentRoundId);
const panel = computed(() => normalizeScene(s.value?.scene));
const scorePanel = computed(() => panel.value === 'playing');
const lastBp = computed(() => s.value?.bp?.retract);
const panelHeading = computed(() => s.value?.warmup ? 'Warm-up · 热身' : ({ waiting: '队伍名单与就绪', roll: 'Roll 点数与先手', mappool: '图池 Ban / Pick', playing: '比分与赛果', victory: '全场胜方', pause: '暂停管理' }[panel.value]));
const scenes = [['waiting', '等待'], ['roll', 'Roll / 先手'], ['mappool', '图池 / BP'], ['playing', 'Playing'], ['victory', 'Winner']] as const;
const form = reactive({ title: 'OCLR S11', a: '', b: '', rosterA: '', rosterB: '', pool: '', mode: '4v4', source: '4x3', stageName: '', bestOf: '', bpRule: '' });
const rollForm = reactive({ a: '', b: '', winner: '', pickFirst: '', banFirst: '' });
const regularRollFields = [['winner', 'Roll 胜方'], ['pickFirst', '先 Pick'], ['banFirst', '先 Ban']] as const;
const rollFields = computed(() => exhibition.value ? regularRollFields.filter(([field]) => field !== 'banFirst') : regularRollFields);
const rollSetting = (field: keyof typeof rollForm) => `roll-${field}`;
const autoForm = reactive({ bp: true, scenes: true, results: true, profile: 'unverified', left: '', right: '', wsUrl: '' as string | null });
const actionForm = reactive({ kind: '', team: '', slot: -1 });
const mapForm = reactive({ entryId: '', pickedBy: '' });
const poolEntryId = ref('');
const poolAnchor = ref<HTMLElement>();
function closePoolMenu() {
  poolAnchor.value = undefined;
  poolEntryId.value = '';
}
function openPoolMenu(event: MouseEvent, entryId = '') {
  const anchor = event.currentTarget as HTMLElement;
  if (poolAnchor.value === anchor) { closePoolMenu(); return; }
  poolAnchor.value = anchor;
  poolEntryId.value = entryId;
}
const poolSelection = computed(() => entry(poolEntryId.value));
const poolRecordingBlocked = computed(() => s.value?.paused || !!s.value?.incident || s.value?.bp?.stopped ||
  round.value?.status === 'playing' || poolSelection.value?.mod === 'TB');
const markEntryId = ref('');
const armedAction = ref('');
const actionContext = computed(() => JSON.stringify([s.value?.id, s.value?.action?.id, s.value?.currentRoundId,
  round.value?.status, s.value?.poolChoice, s.value?.scene, s.value?.paused, s.value?.incident?.at]));
watch(actionContext, () => { armedAction.value = ''; closePoolMenu(); });
const hasPoolMarks = computed(() => {
  const state = s.value;
  if (!state) return false;
  return state.pool.some(entry => entry.mod !== 'TB' && poolDisplay(state, entry.id).status !== 'open');
});
const selection = reactive({ edition: 's11', fixtureId: '', poolId: '', leftTeamId: '', rightTeamId: '' });
const resultRound = ref('');
const reason = ref('');
const localError = ref('');
const settings = ref(false);
const setupTab = ref<'match' | 'game' | 'obs'>('match');
const titleBrand = computed(() => s.value?.match.custom ? s.value.match.title || '自定义赛事' : 'OCLR');
watch([settings, titleBrand], ([open, brand]) => { document.title = `${brand} · ${open ? '比赛配置' : '直播员控制台'}`; }, { immediate: true });
const startupDialog = ref<HTMLDialogElement>();
const startupChoice = computed(() => snapshot.value?.startupChoice);
watch([startupChoice, startupDialog], ([token, dialog]) => {
  if (token && dialog && !dialog.open) dialog.showModal();
  else if (!token) dialog?.close();
}, { flush: 'post' });
async function chooseStartup(fresh: boolean) {
  if (!startupChoice.value || disabled.value) return;
  const ok = await command(fresh ? 'next-match' : 'continue-match', { startupChoice: startupChoice.value });
  if (ok && fresh) {
    settings.value = true;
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
let initializeMatchId = '';
const settingMessages = reactive<Record<string, string>>({});
const rollStatus = computed(() => {
  const messages = Object.entries(settingMessages).filter(([key]) => key.startsWith('roll-')).map(([, message]) => message);
  return messages.find(message => message !== '已同步') || messages[0] || '修改后立即生效。';
});
const dirtySettings = new Set<string>();
const settingQueue = new Map<string, number>();
const settingVersions = new Map<string, number>();
const settingContexts = new Map<string, string | null>();
const settingTimers = new Map<string, ReturnType<typeof setTimeout>>();
let drainingSettings = false;
const diagnostics = ref(false);
const { area: programArea, connected: obsConnected, image: programImage, message: programMessage,
  streamLabel, recordLabel } = useObsProgram(obs);
const adjustments = ref(false);
watch([settings, diagnostics, () => s.value?.warmup], closePoolMenu);
const incidentOpen = ref(false);
const feedback = ref('');
let feedbackTimer: ReturnType<typeof setTimeout>;
function showFeedback(message: string) {
  clearTimeout(feedbackTimer);
  feedback.value = message;
  feedbackTimer = setTimeout(() => { feedback.value = ''; }, 5000);
}
const feedbackKind = ref('success');
const exForm = reactive({ a: 2, b: 2 });
const canEnableEx = computed(() => round.value?.status === 'prepared' && !!entry(round.value.entryId) && entry(round.value.entryId)?.mod !== 'TB');
const exHint = computed(() => entry(round.value?.entryId)?.mod === 'TB' ? '本图为 TB，不能开启 EX。'
  : canEnableEx.value ? '由直播员手动设置；开启／关闭不会自动扣次数。'
  : !round.value || ['recorded', 'void'].includes(round.value.status) ? '先准备本局谱面，再开启 EX。'
  : '本局已开始；可关闭 EX，不能更换开启方。');
const exUnavailable = (team: Team) => s.value?.ex.team !== team && (!canEnableEx.value || !s.value?.ex.remaining[team]);
const correctedScore = reactive({ a: 0, b: 0 });
const incidentReason = ref('');
const incidentLabels = { 'prestart-abort': '比赛未能开始', abort: '比赛开始后中止', 'player-disconnect': '有人尚未结束 · 等待核对', spectator: '观战故障 / Panic', unverified: '观战信号异常 · 原因待核对' };
const plan = reactive({ rows: [] as { team: Team | ''; kind: 'ban' | 'pick' | ''; slot: number }[], verifiedBy: '' });
const canHandleRound = computed(() => !!round.value && ['prepared', 'playing', 'ranking'].includes(round.value.status));
const canContinueRound = computed(() => round.value?.status === 'prepared' || (round.value?.status === 'playing' && live.value?.tosu.status === 'live' &&
  live.value.tosu.data?.tourney?.ipcState === 3 && live.value.tosu.data?.beatmap.id === entry(round.value.entryId)?.beatmapId));
const hasMatchRecords = computed(() => !!s.value?.canUndo);
const roundStatus = { prepared: '已选图 · 比赛尚未开始', playing: '本局进行中', ranking: '结算待记录', recorded: '已计胜', void: '已作废' };
let initialized = '';
let matchKey = '';
let rollKey = '';
let autoKey = '';
let exKey = '';
let actionKey = '';
let planKey = '';
let mapKey = '';
let incidentRoundKey = '';
let incidentKey = '';
const needsResult = (r: Round) => ['playing', 'ranking'].includes(r.status) && r.resultSource !== 'series-correction';
const roundStatusLabel = (r: Round) => r.resultSource === 'series-correction' ? '比分已校正 · 本图已处理'
  : r.status === 'recorded' && !r.winner ? '已记录平局' : roundStatus[r.status];
watch(s, value => {
  if (!value) return;
  const nextIncidentRoundKey = `${value.id}:${value.currentRoundId}`;
  if (incidentRoundKey !== nextIncidentRoundKey) { incidentRoundKey = nextIncidentRoundKey; incidentReason.value = ''; incidentOpen.value = false; }
  const nextIncidentKey = value.incident?.at || '';
  if (incidentKey !== nextIncidentKey) {
    incidentKey = nextIncidentKey;
    if (!value.incident || value.incident.source === 'tosu') incidentReason.value = '';
    if (!value.incident) incidentOpen.value = false;
  }
  if (initialized !== value.id) {
    initialized = value.id;
    feedback.value = ''; feedbackKind.value = 'success'; localError.value = '';
    for (const timer of settingTimers.values()) clearTimeout(timer);
    settingTimers.clear(); settingQueue.clear(); dirtySettings.clear(); settingVersions.clear();
    for (const key of Object.keys(settingMessages)) delete settingMessages[key];
    plan.rows = []; plan.verifiedBy = ''; poolEntryId.value = ''; markEntryId.value = '';
    Object.assign(mapForm, { entryId: '', pickedBy: '' });
    settingContexts.clear();
    Object.assign(selection, { edition: catalog.value?.edition || value.match.edition || 's11', fixtureId: '', poolId: '', leftTeamId: '', rightTeamId: '' });
    resultRound.value = ''; reason.value = ''; incidentReason.value = ''; adjustments.value = false;
  }
  const nextMatchKey = JSON.stringify([value.id, value.match.stageName, value.match.bestOf, value.match.bpRule, value.match.title, value.match.teams, value.match.mode, value.match.source, value.pool]);
  if (nextMatchKey !== matchKey) {
    matchKey = nextMatchKey;
    const fields = { stageName: value.match.stageName || '', bestOf: value.match.bestOf == null ? '' : String(value.match.bestOf), bpRule: value.match.bpRule || '',
      title: value.match.title, a: value.match.teams.a.name, b: value.match.teams.b.name,
      rosterA: formatRosterInput(value.match.teams.a.roster), rosterB: formatRosterInput(value.match.teams.b.roster),
      pool: value.pool.map(e => `${e.label} ${e.beatmapId} ${e.title}`).join('\n'), mode: value.match.mode, source: value.match.source };
    for (const [key, field] of Object.entries(fields)) {
      if (!dirtySettings.has(key)) (form as Record<string, string>)[key] = field;
    }
  }
  const nextRollKey = JSON.stringify([value.id, value.roll]);
  if (rollKey !== nextRollKey) {
    rollKey = nextRollKey;
    for (const field of Object.keys(rollForm) as (keyof typeof rollForm)[]) {
      if (!dirtySettings.has(rollSetting(field))) rollForm[field] = String(value.roll[field] ?? '');
    }
  }
  const nextAutoKey = JSON.stringify([value.id, value.auto]);
  if (autoKey !== nextAutoKey) { autoKey = nextAutoKey; if (!dirtySettings.has('auto')) Object.assign(autoForm, value.auto); }
  const nextExKey = JSON.stringify([value.id, value.ex]);
  if (exKey !== nextExKey) {
    exKey = nextExKey;
    for (const team of ['a', 'b'] as const) if (!dirtySettings.has(`ex-${team}`)) exForm[team] = value.ex.remaining[team];
  }
  const current = value.rounds.find(r => r.id === value.currentRoundId);
  const nextMapKey = JSON.stringify([value.id, current?.id, current?.entryId, current?.pickedBy, current?.status]);
  if (mapKey !== nextMapKey) {
    mapKey = nextMapKey;
    if (!dirtySettings.has('round')) Object.assign(mapForm, { entryId: current?.entryId || '', pickedBy: current?.pickedBy || '' });
  }
  const nextActionKey = JSON.stringify([value.id, value.action, value.queue]);
  if (actionKey !== nextActionKey) {
    actionKey = nextActionKey;
    if (!dirtySettings.has('action')) Object.assign(actionForm, value.action ? { kind: value.action.kind, team: value.action.team, slot: value.action.slot ?? -1 } : { kind: '', team: '', slot: -1 });
  }
  const nextPlanKey = JSON.stringify([value.id, value.queue, value.planVerification]);
  if (planKey !== nextPlanKey) {
    planKey = nextPlanKey;
    if (!dirtySettings.has('plan')) {
      plan.rows = value.queue.map(a => ({ team: a.team, kind: a.kind, slot: a.slot ?? -1 }));
      plan.verifiedBy = value.planVerification || '';
    }
  }
  for (const team of ['a', 'b'] as const) {
    if (!dirtySettings.has(`series-${team}`)) correctedScore[team] = value.series[team];
  }
  if (!resultRound.value || !value.rounds.some(r => r.id === resultRound.value && needsResult(r))) {
    resultRound.value = value.rounds.find(needsResult)?.id || '';
  }
});
const run = async (type: string, payload: unknown = {}) => {
  localError.value = '';
  const ok = await command(type, payload);
  if (ok) {
    const messages: Record<string, string> = {
      auto: '自动跟随设置已更新。',
      display: `已切到${sceneLabels[normalizeScene(s.value?.scene)]}。`,
      pause: '已展示暂停画面，比赛记录保留。准备好后点击返回原画面。',
      resume: '已返回原画面，暂停期间的赛果请核对后补记。',
      start: '已标记本局开始，正在播出比赛画面。正常结束后自动结算，异常时可先等待。',
      'set-action': '已设置当前队伍与动作。点选谱面，或等待裁判在房间换图。',
      'next-match': keepRoomBinding.value ? '已初始化，保留房间连接并继续跟随；未跟踪的赛果不补记。' : '已初始化，请重新设置比赛。误操作可撤销上一项。',
      'clear-records': '已撤销全部比赛记录；队伍、名单、图池与自动跟随设置保留。',
      undo: `已撤销上一项。当前系列比分 ${series.value.a} : ${series.value.b}，请核对当前图后继续。`,
    };
    const recorded = s.value?.warmup && type === 'display' ? '已手动切换热身播出画面。' : s.value?.history.at(-1)?.message || '';
    const fallback = messages[type] || ({ 'prepare-round': '本图已准备，等待比赛开始。', 'record-result': '已记录本图胜方。', 'correct-result': '已修正本图胜方。', 'retract-result': '已撤回本图计胜，请核对赛果。', 'referee-replay': '已按裁判决定准备原图重赛。', 'resolve-incident': '已继续原局。', 'void-round': '已作废本图，可重新选图。', ranking: '已标记本图结束，成绩尚未计胜。' } as Record<string, string>)[type] || '';
    showFeedback(recorded || fallback || '操作已同步。');
    feedbackKind.value = type === 'undo' ? 'undo' : 'success';
  }
  return ok;
};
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
    feedbackKind.value = 'undo';
  } else clearRecordsError.value = error.value || '未能撤销，请稍后重试。';
}
async function initializeMatch() {
  if (s.value?.id !== initializeMatchId) {
    initializeError.value = '比赛已切换，请关闭后重新操作。';
    return;
  }
  if (await run('next-match', { keepRoomBinding: keepRoomBinding.value })) {
    initializeDialog.value?.close();
    settings.value = !keepRoomBinding.value; diagnostics.value = false;
  } else initializeError.value = error.value || '初始化未完成，请稍后重试。';
}
async function changeStage(stage: string | number) {
  await run('set-stage', { stage });
}
function adjustExCount(team: Team, delta: number) {
  if (!s.value) return;
  const remaining = { ...s.value.ex.remaining, [team]: s.value.ex.remaining[team] + delta };
  return run('ex', { team: s.value.ex.team, remaining });
}
function setExTeam(team: Team | null) {
  if (!s.value || disabled.value || team === s.value.ex.team || (team && exUnavailable(team))) return;
  return run('ex', { team, remaining: { ...s.value.ex.remaining } });
}

function parsePool(): PoolEntry[] {
  return form.pool.split('\n').filter(line => line.trim()).map((line, index) => {
    const match = line.trim().match(/^((NM|HD|HR|DT|FM|CA|TB)\d*)\s+(\d+)(?:\s+(.+))?$/i);
    if (!match) throw new Error(`图池第 ${index + 1} 行：使用「标签 谱面ID 标题」格式`);
    const label = match[1]!.toUpperCase();
    const existing = s.value?.pool.find(e => e.label === label) || s.value?.pool.find(e => e.beatmapId === Number(match[3]));
    return { id: existing?.id || label, label, mod: match[2]!.toUpperCase(), beatmapId: Number(match[3]), title: match[4] || '', artist: existing?.artist || '', difficulty: existing?.difficulty || '',
      ...(existing?.beatmapId === Number(match[3]) && existing.setId ? { setId: existing.setId } : {}) };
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
  if (key === 'round') settingContexts.set(key, s.value?.currentRoundId ?? null);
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
      const scoreTeam = key === 'series-a' ? 'a' : key === 'series-b' ? 'b' : null;
      settingMessages[key] = '正在同步…';
      try {
        let type = 'setting';
        let payload: unknown;
        if (scoreTeam) {
          const value = correctedScore[scoreTeam];
          if (!Number.isInteger(value) || value < 0 || value > target.value) throw new Error(`请输入 0 到 ${target.value} 之间的整数，空白不会记为 0`);
          type = 'set-series'; payload = seriesPayload(scoreTeam, value);
        } else if (key === 'bpRule') {
          type = 'set-bp-rule'; payload = { value: form.bpRule };
        } else if (key === 'bestOf') {
          payload = { field: key, value: String(form.bestOf).trim() === '' ? null : Number(form.bestOf) };
        } else if (key === 'auto') {
          type = 'auto'; payload = { bp: autoForm.bp, scenes: autoForm.scenes, results: autoForm.results, ...(s.value?.match.custom ? { wsUrl: autoForm.wsUrl } : {}) };
        } else if (key === 'round') {
          const value = mapForm;
          if (!value.entryId || (entry(value.entryId)?.mod !== 'TB' && !value.pickedBy)) throw new Error('请选择谱面与选图队伍，完整后自动生效');
          if (settingContexts.get(key) !== (s.value?.currentRoundId ?? null)) throw new Error('本局已切换，请在最新轮次重新修改');
          type = 'adjust-round';
          payload = { ...value, ...(entry(value.entryId)?.mod === 'TB' ? { pickedBy: null } : {}), ifCurrentRoundId: settingContexts.get(key) };
        } else if (key === 'action') {
          if (!actionForm.team || !actionForm.kind || (actionForm.kind === 'ban' && ![0, 1].includes(actionForm.slot))) throw new Error('请选择队伍、动作及 Ban 槽，完整后自动生效');
          type = 'set-action'; payload = { action: { ...actionForm } };
        } else if (key.startsWith('ex-')) {
          const team = key === 'ex-a' ? 'a' : key === 'ex-b' ? 'b' : null;
          if (team && (!Number.isInteger(exForm[team]) || exForm[team] < 0 || exForm[team] > 2)) throw new Error('请输入 0 到 2 之间的整数，空白不会记为 0');
          type = 'ex'; payload = { team: s.value!.ex.team,
            remaining: { ...s.value!.ex.remaining, ...(team ? { [team]: exForm[team] } : {}) } };
        } else if (key.startsWith('roll-')) {
          const field = key.slice(5) as keyof typeof rollForm;
          const raw = rollForm[field];
          type = 'set-roll';
          payload = { [field]: raw === '' ? null : field === 'a' || field === 'b' ? Number(raw) : raw };
        } else if (key === 'plan') {
          if (plan.rows.some(row => !row.team || !row.kind || (row.kind === 'ban' && ![0, 1].includes(row.slot)))) throw new Error('请选择每项队伍、动作及 Ban 槽，完整后自动生效');
          type = 'set-plan'; payload = { queue: plan.rows.map(row => ({ ...row })), verifiedBy: plan.verifiedBy };
        } else if (key === 'edition') {
          selection.fixtureId = ''; selection.poolId = ''; selection.leftTeamId = ''; selection.rightTeamId = '';
          type = 'load-edition'; payload = { edition: selection.edition };
        } else if (key === 'import') {
          if (!selection.poolId || !selection.leftTeamId || !selection.rightTeamId) throw new Error('请选择完整对阵与图池；选择完成后自动生效');
          type = 'import-match'; payload = { ...selection, title: form.title, stage: s.value?.match.stage, mode: form.mode, source: form.source };
        } else if (key === 'a' || key === 'b') payload = { field: 'team-name', team: key, value: form[key] };
        else if (key === 'rosterA' || key === 'rosterB') {
          const team = key === 'rosterA' ? 'a' : 'b';
          payload = { field: 'roster', team, value: parseRosterInput(form[key]) };
        } else payload = { field: key, value: key === 'pool' ? parsePool() : form[key as keyof typeof form] };
        let ok = await run(type, payload);
        // A confirmed version conflict applied nothing. Retry this idempotent setting once against the returned snapshot.
        if (!ok && error.value.startsWith('会话已被其他操作更新') && s.value?.id === sessionId && settingVersions.get(key) === version) {
          if (scoreTeam) payload = seriesPayload(scoreTeam, correctedScore[scoreTeam]);
          if (key === 'ex-a' || key === 'ex-b') { const team = key === 'ex-a' ? 'a' : 'b'; payload = { team: s.value!.ex.team, remaining: { ...s.value!.ex.remaining, [team]: exForm[team] } }; }
          ok = await run(type, payload);
        }
        if (s.value?.id === sessionId && settingVersions.get(key) === version) {
          settingMessages[key] = ok ? '已同步' : error.value || '未同步，请检查后重新修改';
          if (ok) {
            dirtySettings.delete(key);
            if (scoreTeam && s.value) correctedScore[scoreTeam] = s.value.series[scoreTeam];
            if (key.startsWith('roll-') && s.value) {
              const field = key.slice(5) as keyof typeof rollForm;
              rollForm[field] = String(s.value.roll[field] ?? '');
            }
            if (key === 'auto' && s.value) Object.assign(autoForm, s.value.auto);
          }
        }
      } catch (e) { if (settingVersions.get(key) === version) settingMessages[key] = (e as Error).message; }
    }
  } finally { drainingSettings = false; }
}
watch([busy, connection], () => { void drainSettings(); });

function recordResult(winner: Team | null, roundId = resultRound.value) {
  return run('record-result', { roundId, winner, keepDisplay: true,
    reviewReason: s.value?.incident?.roundId === roundId ? incidentNote('直播员已核对实际成绩，人工记录胜方') : undefined });
}
async function confirmReplayFinished(roundId: string) {
  if (await run('confirm-replay-finished', { roundId })) resultRound.value = roundId;
}
const markPool = (status: 'open' | 'banned' | 'picked', team: Team | null) => run('map-mark', { entryId: markEntryId.value, status, team });
const clearPoolMarksDialog = ref<HTMLDialogElement>();
watch(() => s.value?.id, () => clearPoolMarksDialog.value?.close());
function clearAllPoolMarks() {
  clearPoolMarksDialog.value?.close();
  return run('clear-pool-marks');
}
const banMessages = reactive<Record<string, string>>({});
const banSlotValue = (team: Team, slot: number) => s.value?.bans[team][slot]
  ? `map:${s.value.bans[team][slot]}` : s.value?.emptyBans?.[team][slot] ? 'empty' : 'unknown';
const banOptions = (team: Team, slot: number) => (s.value?.pool || []).filter(candidate => {
  const state = s.value!;
  if (candidate.id === state.bans[team][slot]) return true;
  return candidate.mod !== 'TB' && !state.rounds.some(r => r.entryId === candidate.id && r.status !== 'void') &&
    !(['a', 'b'] as const).some(side => state.bans[side].some((id, index) => id === candidate.id && (side !== team || index !== slot))) &&
    (!['HD', 'HR', 'DT'].includes(candidate.mod) || !state.bans[team].some((id, index) => index !== slot && entry(id)?.mod === candidate.mod));
});
async function correctBan(team: Team, slot: number, value: string | number) {
  const key = `${team}:${slot}`;
  banMessages[key] = '正在同步…';
  const selected = String(value);
  const ok = await run('correct-ban', { team, slot, entryId: selected.startsWith('map:') ? selected.slice(4) : null, empty: selected === 'empty' });
  banMessages[key] = ok ? '已同步，可撤销上一项。' : error.value || '未同步，请重新选择。';
}
async function choosePoolAction(team: Team, kind: 'ban' | 'pick') {
  const anchor = poolAnchor.value;
  if (poolEntryId.value) {
    if (await run('choose-pool-map', { entryId: poolEntryId.value, team, kind })) {
      closePoolMenu();
      anchor?.focus({ preventScroll: true });
    }
    return;
  }
  const previousRound = s.value?.currentRoundId;
  if (await run('select-bp-action', { team, kind, applyRoomMap: true })) {
    if (s.value?.currentRoundId === previousRound && s.value?.poolChoice?.team === team && s.value.poolChoice.kind === kind) {
      armedAction.value = actionContext.value;
    }
    closePoolMenu();
    anchor?.focus({ preventScroll: true });
  }
}
async function choosePoolMap(entryId: string, event: MouseEvent) {
  const choice = s.value?.poolChoice;
  if (armedAction.value === actionContext.value && choice && entry(entryId)?.mod !== 'TB') {
    if (await run('choose-pool-map', { entryId, ...choice })) armedAction.value = '';
  } else openPoolMenu(event, entryId);
}
const note = (fallback: string) => reason.value.trim() || fallback;
const incidentNote = (fallback: string) => incidentReason.value.trim() || fallback;
const hold = (kind: string, message: string) => run(round.value?.status === 'recorded' ? 'wait-result' : 'incident', { kind, reason: incidentNote(message) });
const showIncidents = () => {
  settings.value = false; diagnostics.value = false;
  incidentOpen.value = s.value?.incident ? true : !incidentOpen.value;
  if (incidentOpen.value) {
    requestAnimationFrame(() => document.getElementById('incident-panel')?.scrollIntoView({ behavior: 'instant', block: 'nearest' }));
  }
};
const showManualResult = async () => {
  settings.value = false; diagnostics.value = false;
  if (!scorePanel.value) await display('playing');
  requestAnimationFrame(() => document.getElementById('manual-result')?.scrollIntoView({ behavior: 'instant', block: 'start' }));
};
const showAdjustments = () => {
  settings.value = false; diagnostics.value = false; adjustments.value = true;
  requestAnimationFrame(() => {
    const element = document.getElementById('manual-adjustments');
    element?.scrollIntoView({ behavior: 'instant', block: 'start' });
    element?.querySelector('summary')?.focus({ preventScroll: true });
  });
};
const showBanCorrection = () => {
  settings.value = false; diagnostics.value = false; adjustments.value = true;
  requestAnimationFrame(() => {
    const section = document.getElementById('real-ban-section');
    section?.scrollIntoView({ behavior: 'instant', block: 'nearest' });
    section?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  });
};
async function openSetupTab(tab: 'match' | 'game' | 'obs') {
  settings.value = true;
  diagnostics.value = false;
  setupTab.value = tab;
  await nextTick();
  if (tab === 'match') {
    const rosterSettings = document.getElementById('team-roster-settings') as HTMLDetailsElement | null;
    if (rosterSettings) {
      rosterSettings.open = true;
      rosterSettings.scrollIntoView({ behavior: 'instant', block: 'nearest' });
      rosterSettings.querySelector('summary')?.focus({ preventScroll: true });
      return;
    }
  }
  document.getElementById(`setup-tab-${tab}`)?.focus();
}
function poolCardView(id: string) {
  const state = s.value;
  if (!state) return { state: 'open', team: null as Team | null, badge: '' };
  const mark = poolDisplay(state, id);
  if (mark.status === 'open') return { state: 'open', team: null as Team | null, badge: '' };
  if (mark.status === 'banned') return { state: 'banned', team: mark.team, badge: `${mark.team ? names.value[mark.team] + ' ' : ''}Ban` };
  const isTb = entry(id)?.mod === 'TB';
  const current = round.value;
  const isCurrent = !!current && current.entryId === id && ['prepared', 'playing', 'ranking'].includes(current.status) && current.resultSource !== 'series-correction';
  if (isCurrent) {
    return {
      state: 'picked',
      team: mark.team,
      badge: isTb ? '决胜图 · 当前本局' : `${mark.team ? names.value[mark.team] + ' · ' : ''}当前 Pick`,
    };
  }
  const winner = poolWinner(state, id);
  const finished = mark.status === 'used' || !!winner || state.rounds.some(r => r.entryId === id && r.status !== 'void' && (r.status === 'recorded' || r.resultSource === 'series-correction'));
  if (finished) {
    return {
      state: 'used',
      team: winner ?? mark.team,
      badge: isTb ? (winner ? `决胜图 · ${names.value[winner]} 胜` : '决胜图 · 已完赛')
        : winner ? `已完赛 · ${names.value[winner]} 胜` : mark.team ? `${names.value[mark.team]} · 已完赛` : '已完赛',
    };
  }
  return {
    state: 'marked',
    team: mark.team,
    badge: isTb ? '决胜图' : `${mark.team ? names.value[mark.team] + ' ' : ''}Pick`,
  };
}
const nextStep = computed(() => s.value?.warmup ? '热身仅影响播出显示，可随时手动关闭；比赛记录与房间观测继续。' : operatorNextStep(s.value, panel.value, connection.value, !!roomScores.value, target.value, poolEntryId.value, liveRoom(snapshot.value, connection.value)?.ipcState, roomReview.value));
const bpPhases: { id: BpPhase; label: string }[] = [
  { id: 'ban1', label: '第一轮 Ban' },
  { id: 'pick1', label: '第一轮 Pick' },
  { id: 'ban2', label: '第二轮 Ban' },
  { id: 'pick2', label: '第二轮 Pick' },
];
const availableBpPhases = computed(() => bpPhases.filter(phase => s.value?.bp?.phases?.includes(phase.id) ?? true));
const bpPhase = computed(() => s.value?.bp?.phase || null);
const bpPhaseDisabled = computed(() => disabled.value || !s.value || !!s.value.warmup || s.value.paused || !!s.value.incident ||
  !s.value.bp || s.value.bp.stopped || !!s.value.bp.waiting || (!['roll', 'manual'].includes(s.value.bp.mode) && !s.value.bp.canStart));
async function jumpBpPhase(phase: BpPhase) {
  if (await run('jump-bp-phase', { phase })) {
    poolEntryId.value = '';
  }
}
const gameStatus = computed(() => live.value?.sources?.tosu === 'simulated' && live.value?.tosu.status === 'live' ? '游戏模拟信号已连接' : ({ live: '游戏数据已连接', stale: '游戏数据已过期', 'invalid-data': '游戏数据暂不可用', error: '游戏未连接 · 请检查连接设置', disconnected: '游戏连接中断 · 正在重连', connecting: '正在连接游戏', stopped: '游戏数据已停止', idle: '尚未接入游戏数据' }[live.value?.tosu.status || 'idle'] || '等待游戏数据'));
const gameStatusTone = computed<'good' | 'warn' | 'danger'>(() => {
  const status = live.value?.tosu.status;
  if (status === 'live') return 'good';
  if (status === 'error' || status === 'disconnected' || status === 'invalid-data' || status === 'stopped') return 'danger';
  return 'warn';
});
const situationNeedsAttention = computed(() => {
  const state = s.value;
  if (connection.value !== 'synced' || !state) return true;
  if (state.paused || !!state.incident || !!roomReview.value) return true;
  if (round.value?.status === 'ranking' && round.value.resultSource !== 'series-correction') return true;
  return false;
});
const toolbarStatusTone = computed<'good' | 'warn' | 'danger'>(() => {
  const state = s.value;
  if (connection.value !== 'synced' || !state) return 'danger';
  if (roomReview.value || state.incident) return 'danger';
  if (state.warmup || state.paused || enabledFollows.value < 3 || state.sceneOverride) return 'warn';
  return 'good';
});
const toolbarFollowTarget = computed(() => {
  const state = s.value;
  if (connection.value !== 'synced' || !state || state.warmup || roomReview.value || state.incident || state.paused) return false;
  if (!enabledFollows.value) return true;
  return enabledFollows.value < 3 && round.value?.resultSource !== 'series-correction' && !state.sceneOverride;
});
const toolbarFollowText = computed(() => {
  const state = s.value;
  if (connection.value !== 'synced' || !state) return '控制台连接中断';
  if (state.warmup) return 'Warm-up · 热身显示中';
  if (roomReview.value) return '房间用图待核对';
  if (state.incident) return '等待核对 · 暂不计胜';
  if (state.paused) return '播出已暂停 · 记录保留';
  if (!enabledFollows.value) return '自动跟随已关闭 · 去开启 →';
  if (round.value?.resultSource === 'series-correction') return '系列比分已确认 · 等待下一图';
  if (state.sceneOverride) return '手动保持画面 · 下次事件自动接回';
  if (enabledFollows.value < 3) return `自动跟随已开 ${enabledFollows.value}/3 · 设置 →`;
  return '自动跟随已开启（BP · 画面 · 计胜）';
});
const gamePillInteractive = computed(() => connection.value === 'synced' && (!setupRoom.value || live.value?.tosu.status !== 'live'));
const gamePillTone = computed<'good' | 'warn' | 'danger'>(() => {
  if (live.value?.tosu.status === 'live' && setupRoom.value) return 'good';
  if (live.value?.tosu.status === 'live') return 'warn';
  return gameStatusTone.value;
});
const gamePillLabel = computed(() => {
  if (live.value?.tosu.status === 'live' && setupRoom.value) {
    return live.value.sources?.tosu === 'simulated' ? '模拟房间已连接' : '比赛房间已连接';
  }
  if (live.value?.tosu.status === 'live') return '已连 tosu · 等待进房 →';
  const short: Record<string, string> = {
    stale: '游戏数据已过期 · 检查 →',
    'invalid-data': '游戏数据不可用 · 检查 →',
    error: '游戏未连接 · 检查设置 →',
    disconnected: '游戏重连中 · 查看 →',
    connecting: '正在连接游戏 · 查看 →',
    stopped: '游戏数据已停止 · 查看 →',
    idle: '尚未接入游戏 · 配置 →',
  };
  return short[live.value?.tosu.status || 'idle'] || '等待游戏数据 · 查看 →';
});
const isRecommendedAction = (team: Team, kind: 'ban' | 'pick') =>
  !!s.value?.action && s.value.action.team === team && s.value.action.kind === kind && !s.value.bp?.stopped;
const recommendedAction = computed(() => {
  const action = s.value?.action;
  if (!action || s.value?.bp?.stopped || poolRecordingBlocked.value) return null;
  return action;
});
const alternatePoolActions = (team: Team) => (['pick', 'ban'] as const).filter(kind =>
  recommendedAction.value?.team !== team || recommendedAction.value.kind !== kind);
const canSkipCurrentBan = computed(() => {
  const state = s.value;
  const action = state?.action;
  if (!state?.bp?.canApply || action?.kind !== 'ban' || ![0, 1].includes(action.slot ?? -1)) return false;
  const slot = action.slot!;
  return !state.bans[action.team][slot] && !state.emptyBans?.[action.team]?.[slot];
});
const situationWinnerReady = computed(() => {
  const state = s.value;
  if (!state || state.warmup || state.paused || state.incident || roomReview.value || panel.value === 'victory') return false;
  if (round.value?.status === 'playing' || (round.value?.status === 'ranking' && round.value.resultSource !== 'series-correction')) return false;
  return canShowWinner('a') || canShowWinner('b') || !!exhibitionProgress.value?.draw;
});
const selectedResultRound = computed(() => s.value?.rounds.find(r => r.id === resultRound.value));
const resultNeedsConfirm = computed(() => selectedResultRound.value?.status === 'ranking');
function stepSeriesScore(team: Team, delta: number) {
  const current = Number.isInteger(correctedScore[team]) ? correctedScore[team] : (s.value?.series[team] ?? 0);
  const next = Math.max(0, Math.min(target.value, current + delta));
  if (next === correctedScore[team] && next === s.value?.series[team]) return;
  correctedScore[team] = next;
  scheduleSetting(`series-${team}`, true);
}
const latestResult = computed(() => [...(s.value?.rounds || [])].reverse().find(r => r.status === 'recorded'));
const seriesPayload = (team: Team, value: number) => ({ ...s.value!.series, [team]: value, reason: note('直播员核对后直接校正系列比分') });
const winnerSwitchContext = computed(() => {
  const state = s.value;
  if (!state) return null;
  return {
    warmup: !!state.warmup,
    paused: !!state.paused,
    incident: !!state.incident,
    roomReview: !!roomReview.value,
    phase: state.phase,
    committedWinner: state.winner ?? null,
    winnerPending: !!state.winnerPending,
    roundStatus: round.value?.status ?? null,
    roundResultSource: round.value?.resultSource ?? null,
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
  return cmd.payload.team ? `直接展示 ${names.value[cmd.payload.team]} Winner` : '直接展示表演赛平局';
});
const display = (scene: string) => {
  const cmd = resolveSceneDisplayCommand(scene, winnerSwitchContext.value);
  return run(cmd.type, cmd.payload);
};
const setupRoom = computed(() => liveRoom(snapshot.value, connection.value));
const enabledFollows = computed(() => [s.value?.auto.bp, s.value?.auto.scenes, s.value?.auto.results].filter(Boolean).length);
const setupSource = computed(() => s.value?.match.custom ? '本地赛事资料' : ({ 'oclr-streaming': 'OCLR 直播任务', 'oclr': 'OCLR 已发布资料', 'oclr-archive': 'OCLR 历史资料', 'manual': '人工资料' }[s.value?.match.provenance || ''] || '本场已载入资料'));
const setupGameStatus = computed(() => connection.value !== 'synced' ? '控制台连接中断 · 等待更新' :
  live.value?.tosu.status === 'live' && !setupRoom.value ? '已连接 · 等待有效比赛房间' : gameStatus.value);
const setupTabs = computed(() => [
  { id: 'match', label: '本场资料', status: setupSource.value, icon: CalendarCheck },
  { id: 'game', label: '游戏数据', status: setupGameStatus.value, icon: Gamepad2 },
  { id: 'obs', label: 'OBS', status: obs.status, icon: Monitor },
] as const);
function setupTabKey(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const tabs = setupTabs.value;
  const current = tabs.findIndex(tab => tab.id === setupTab.value);
  let index: number;
  switch (event.key) {
    case 'ArrowLeft': index = (current + tabs.length - 1) % tabs.length; break;
    case 'ArrowRight': index = (current + 1) % tabs.length; break;
    case 'Home': index = 0; break;
    case 'End': index = tabs.length - 1; break;
    default: return;
  }
  const tab = tabs[index]!;
  event.preventDefault();
  setupTab.value = tab.id;
  (event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(`#setup-tab-${tab.id}`)?.focus({ preventScroll: true });
}
const setupGameHint = computed(() => {
  if (connection.value !== 'synced') return '控制台恢复连接后会自动更新状态。';
  if (setupRoom.value) return '';
  if (live.value?.tosu.status === 'live') return '请在 osu!Tourney 进入比赛房间。';
  if (live.value?.tosu.status === 'stale' || live.value?.tosu.status === 'invalid-data') return '请检查 tosu 与 osu!Tourney 是否正常运行。';
  if (s.value?.match.custom && autoForm.wsUrl !== null) return '填写赛事使用的 tosu 地址，再进入比赛房间。';
  return '打开 tosu 与 osu!Tourney，进入比赛房间后会自动连接。';
});
const followOptions = [
  { key: 'bp', label: '自动 Ban / Pick', description: '按当前 BP 动作跟随换图', icon: ListFilter },
  { key: 'scenes', label: '自动切换画面', description: '跟随换图、开打与结算', icon: Monitor },
  { key: 'results', label: '自动计胜', description: '正常结算后按最终队分加赢图', icon: Trophy },
] as const;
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
const onKey = (event: KeyboardEvent) => {
  if (event.isComposing || document.querySelector('dialog[open], [role="listbox"]') || event.ctrlKey || event.metaKey || !event.altKey || event.defaultPrevented || disabled.value) return;
  const element = event.target as HTMLElement;
  if (element?.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(element?.tagName || '')) return;
  const shortcuts: Record<string, string> = { '1': 'waiting', '2': 'roll', '3': 'mappool', '4': 'playing', '5': 'victory' };
  const key = event.code.startsWith('Digit') ? event.code.slice(5) : event.key;
  if (shortcuts[key]) { event.preventDefault(); void display(shortcuts[key]!); }
};
onMounted(() => { window.addEventListener('message', previewReady); previewHeartbeat = setInterval(sharePreview, 5000); pauseClockTimer = setInterval(() => { if (pauseTimer.value || resumeAt.value || winnerPending.value) pauseClockNow.value = Date.now(); }, 250); document.body.classList.add('is-control'); window.addEventListener('keydown', onKey); });
onUnmounted(() => { window.removeEventListener('message', previewReady); clearTimeout(feedbackTimer); clearInterval(previewHeartbeat); clearInterval(pauseClockTimer); for (const timer of settingTimers.values()) clearTimeout(timer); settingQueue.clear(); document.body.classList.remove('is-control'); window.removeEventListener('keydown', onKey); });
const operationTime = (value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour12: false });
</script>

<template>
  <main class="operator" :class="{ 'motion-ready': motionReady }">
    <header class="operator-header">
      <div class="operator-brand"><span class="operator-kicker">{{ s?.match.custom ? 'CUSTOM MATCH' : `OCLR ${s?.match.edition?.toUpperCase() || 'S11'}` }}</span><h1>直播控制台</h1></div>
      <div class="operator-match"><span>{{ names.a }}</span><strong>{{ s?.warmup ? 'Warm-up' : `${series.a} : ${series.b}` }}</strong><span>{{ names.b }}</span></div>
      <div class="operator-edition">{{ s?.match.title }}<br>{{ stageSummary }}</div>
    </header>
    <nav class="operator-tabs" aria-label="控制台页面">
      <div class="operator-page-tabs">
        <button :aria-pressed="!settings && !diagnostics" @click="settings = false; diagnostics = false">比赛现场</button>
        <button :aria-pressed="settings" @click="settings = true; diagnostics = false">比赛配置</button>
      </div>
      <div class="operator-page-links">
        <a class="operator-showcase-link" href="/showcase" data-desktop-page="showcase"><PanelsTopLeft :size="17" aria-hidden="true" /><span>Showcase · 图池演示</span><ArrowRight :size="16" aria-hidden="true" /></a>
        <a class="operator-output-link" href="/overlay" data-desktop-link="overlay" target="_blank" rel="noopener"><Monitor :size="17" aria-hidden="true" /><span>观众画面</span><ArrowUpRight :size="16" aria-hidden="true" /></a>
      </div>
    </nav>
    <p v-if="!s" class="operator-empty">正在连接本场比赛。连接恢复后会自动显示原有记录。</p>
    <template v-if="s">
      <section v-if="!settings && !diagnostics" class="operator-toolbar" aria-label="随时可用的比赛操作">
        <button v-if="toolbarFollowTarget" type="button" class="operator-follow-status status-pill status-pill--action" :data-tone="toolbarStatusTone" @click="openSetupTab('game')">{{ toolbarFollowText }}</button>
        <span v-else class="operator-follow-status status-pill" :data-tone="toolbarStatusTone">{{ toolbarFollowText }}</span>
        <button v-if="!s.paused" :disabled="disabled" :data-unavailable="connection !== 'synced'" title="切到暂停休息画面；若仅需挂起本局计分请点「处理异常」" @click="run('pause', { kind: 'normal' })">暂停画面</button>
        <button v-else class="operator-primary" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('resume')">返回 {{ sceneLabels[s.returnScene as Scene] || '原画面' }}</button>
        <button v-if="round && !s.warmup" :aria-expanded="incidentOpen || !!s.incident" title="保留播出画面，挂起本局自动计胜或按裁判决定重赛" @click="showIncidents()">处理异常</button>
        <button v-if="!s.warmup" @click="showAdjustments">比赛纠错</button>
        <button :disabled="disabled || !s.canUndo" :data-unavailable="connection !== 'synced' || !s.canUndo" @click="run('undo')">撤销上一项</button>
        <button type="button" class="operator-warmup-toggle" :aria-pressed="!!s.warmup" :disabled="disabled" title="热身模式下播出端隐藏系列比分与赢图位，不影响房间观测" @click="run('warmup', { enabled: !s.warmup })">{{ s.warmup ? 'Warm-up · 开启中' : 'Warm-up' }}</button>
      </section>
      <section v-if="!settings && !diagnostics && s.match.custom && !s.warmup && !s.match.bpPreset && !s.match.bpRule" class="operator-warm-time" aria-label="接续自动 BP 流程">
        <label>自动 BP 流程<ControlSelect :value="''" :disabled="disabled || s.paused || !!s.incident" aria-label="接续自动 BP 流程" @change="value => value && run('set-bp-preset', { value })"><option value="">尚未选择；目前只跟随明确的下一动作</option><option value="single-ban-alternate">双方各一次 Ban → 自动交替 Pick（无二轮 Ban）</option></ControlSelect></label>
        <span>选择本场规则后接续后续动作，已有 Ban、Pick、比分和正在进行的比赛保留。未观察到的开场不补造；其他规则在比赛配置中填写。</span>
      </section>
      <div class="operator-notice" :class="{ 'operator-notice--setup': settings, 'operator-notice--has-error': !!(error || localError) }" aria-label="操作反馈" :aria-busy="busy">
        <p v-show="error || localError" role="alert" class="operator-error">{{ localError || error }}</p>
        <p v-show="!error && !localError && feedback" class="operator-feedback" :class="{ 'operator-feedback--undo': feedbackKind === 'undo', 'operator-feedback--toast': !settings }" role="status">{{ feedback }}</p>
      </div>
      <section v-show="settings" class="operator-setup" aria-labelledby="match-configuration-heading">
        <div class="operator-section-head setup-title"><h2 id="match-configuration-heading">比赛配置</h2><span>修改后自动同步</span></div>
        <div class="setup-workspace">
          <div class="setup-sections">
            <div class="setup-health" role="tablist" aria-label="配置类别" @keydown="setupTabKey">
              <button v-for="tab in setupTabs" :id="`setup-tab-${tab.id}`" :key="tab.id" type="button" role="tab"
                :aria-selected="setupTab === tab.id" :tabindex="setupTab === tab.id ? 0 : -1"
                :aria-controls="`setup-${tab.id}`" :aria-labelledby="`setup-label-${tab.id}`"
                :aria-describedby="`setup-status-${tab.id}`" @click="setupTab = tab.id">
                <component :is="tab.icon" aria-hidden="true" />
                <span><b :id="`setup-label-${tab.id}`">{{ tab.label }}</b><small :id="`setup-status-${tab.id}`">{{ tab.status }}</small></span>
              </button>
            </div>
            <section v-show="setupTab === 'match'" id="setup-match" class="setup-panel" role="tabpanel" aria-labelledby="setup-tab-match" tabindex="0">
              <div class="operator-section-head"><h3><CalendarCheck aria-hidden="true" />本场比赛</h3><span class="setup-badge">{{ setupSource }}</span></div>
              <StreamingAccess v-if="snapshot && !s.match.custom" :snapshot="snapshot" :disabled="disabled" />
              <details><summary>编辑本场显示 <span>{{ stageSummary }} · {{ s.match.mode }}</span></summary>
        <div class="setup-meta">
          <label>比赛标题<input v-model="form.title" aria-label="比赛标题" maxlength="160" @input="scheduleSetting('title')" @blur="dirtySettings.has('title') && scheduleSetting('title', true)"><span class="operator-hint" aria-live="polite">{{ settingMessages.title }}</span></label>
          <p v-if="exhibition">阶段：{{ stageSummary }}</p>
          <label v-else-if="!s.match.custom">阶段<ControlSelect :value="s.match.stage" :disabled="disabled" :data-unavailable="connection !== 'synced'" aria-describedby="stage-hint" @change="changeStage"><option value="group">小组赛 · BO11</option><option value="elimination">淘汰赛 · BO11</option><option value="final">决赛 · BO13</option></ControlSelect><span id="stage-hint" class="operator-hint">选择后立即同步播出画面</span></label>
          <label v-if="s.match.custom">比赛阶段名称<input v-model="form.stageName" aria-label="比赛阶段名称" maxlength="80" @input="scheduleSetting('stageName')" @blur="dirtySettings.has('stageName') && scheduleSetting('stageName', true)"><span class="operator-hint" aria-live="polite">{{ settingMessages.stageName || '名称独立于 BO，可自由填写' }}</span></label>
          <label v-if="s.match.custom">BO<input v-model="form.bestOf" aria-label="BO" type="number" min="1" max="31" step="2" @input="scheduleSetting('bestOf')" @blur="dirtySettings.has('bestOf') && scheduleSetting('bestOf', true)"><span class="operator-hint" aria-live="polite">{{ settingMessages.bestOf || '填写明确的奇数（1–31）；不明确请留空等待' }}</span></label>
          <label>常规人数<ControlSelect v-model="form.mode" aria-label="常规人数" @change="scheduleSetting('mode', true)"><option v-if="exhibition">1v1</option><option v-if="exhibition">2v2</option><option>3v3</option><option>4v4</option></ControlSelect><span class="operator-hint" aria-live="polite">{{ settingMessages.mode }}</span></label>
        </div>
              </details>
        <details v-if="!s.match.custom && !exhibition" class="operator-import"><summary>从 OCLR 已发布资料选择 <span>{{ selection.edition.toUpperCase() }}{{ ['oclr', 'oclr-archive'].includes(s.match.provenance || '') ? ' · 已载入场次' : '' }}</span></summary>
          <div class="operator-inline"><label>赛季 slug<input v-model="selection.edition" maxlength="80" @input="scheduleSetting('edition')" @blur="dirtySettings.has('edition') && scheduleSetting('edition', true)"><span class="operator-hint" aria-live="polite">{{ settingMessages.edition }}</span></label></div>
          <p>只读已发布资料；空集合保持为空，不自动填入其他赛季。</p>
          <p v-if="catalog?.kind === 'historical_archive'">{{ catalog.edition?.toUpperCase() }} 历史归档 · {{ catalog.capturedOn }} · 历史比分仅作参考，本地播出从零开始；图池未绑定的历史场次须明确选择图池。</p>
          <p v-for="warning in catalog?.warnings" :key="warning">{{ warning }}</p>
          <div class="setup-meta">
            <label>场次<ControlSelect v-model="selection.fixtureId" @change="fixtureSelected"><option value="">未选择 / 人工对阵</option><option v-for="f in catalog?.fixtures.filter(f => !f.exhibition)" :key="f.id" :value="f.id">{{ f.roundName }} {{ f.label }}</option></ControlSelect><span v-if="catalog?.fixtures.some(f => f.exhibition)" class="operator-hint">表演赛请从上方「OCLR 直播任务」导入。</span></label>
            <label>图池<ControlSelect v-model="selection.poolId" @change="scheduleSetting('import', true)"><option value="">请选择</option><option v-for="p in catalog?.pools" :key="p.id" :value="p.id">{{ p.name }}</option></ControlSelect></label>
            <label>左队<ControlSelect v-model="selection.leftTeamId" @change="scheduleSetting('import', true)"><option value="">请选择</option><option v-for="t in catalog?.teams" :key="t.id!" :value="t.id">{{ t.name }}</option></ControlSelect></label>
            <label>右队<ControlSelect v-model="selection.rightTeamId" @change="scheduleSetting('import', true)"><option value="">请选择</option><option v-for="t in catalog?.teams" :key="t.id!" :value="t.id">{{ t.name }}</option></ControlSelect></label>
          </div><p role="status">{{ settingMessages.import || '选择完整资料后立即使用；不改变已有比赛进度。' }}</p>
        </details>
        <details id="team-roster-settings"><summary>手动编辑队伍、名单与图池 <span>左 {{ s.match.teams.a.roster.length }} 人 · 右 {{ s.match.teams.b.roster.length }} 人 · 图池 {{ s.pool.length }} 张</span></summary>
          <div class="setup-teams">
            <div><label>左队名称<input v-model="form.a" :readonly="automaticTeamNames" aria-label="左队名称" maxlength="80" required @input="scheduleSetting('a')" @blur="dirtySettings.has('a') && scheduleSetting('a', true)"><span class="operator-hint" aria-live="polite">{{ settingMessages.a || (automaticTeamNames ? '从 tosu 房间左队自动读取' : '') }}</span></label><label>左队名单 · 每行「用户名,UID,tier（可选）」<textarea v-model="form.rosterA" aria-label="左队名单 · 每行「用户名,UID,tier（可选）」" @input="scheduleSetting('rosterA')" @blur="dirtySettings.has('rosterA') && scheduleSetting('rosterA', true)" rows="4" placeholder="Alice,12345,C&#10;Bob,67890,t1"></textarea><span class="operator-hint" aria-live="polite">{{ settingMessages.rosterA || '完整队伍名单；用户名和 UID 可省略，只有 UID 时用 UID 作名称。可选第三列 tier：C/Cap/captain/队长/0 为队长，1–100、t1、tier1 为分档；UID 用于房间匹配高亮。' }}</span></label></div>
            <div><label>右队名称<input v-model="form.b" :readonly="automaticTeamNames" aria-label="右队名称" maxlength="80" required @input="scheduleSetting('b')" @blur="dirtySettings.has('b') && scheduleSetting('b', true)"><span class="operator-hint" aria-live="polite">{{ settingMessages.b || (automaticTeamNames ? '从 tosu 房间右队自动读取' : '') }}</span></label><label>右队名单 · 每行「用户名,UID,tier（可选）」<textarea v-model="form.rosterB" aria-label="右队名单 · 每行「用户名,UID,tier（可选）」" @input="scheduleSetting('rosterB')" @blur="dirtySettings.has('rosterB') && scheduleSetting('rosterB', true)" rows="4" placeholder="Alice,12345,C&#10;Bob,67890,t1"></textarea><span class="operator-hint" aria-live="polite">{{ settingMessages.rosterB || '完整队伍名单；用户名和 UID 可省略，只有 UID 时用 UID 作名称。可选第三列 tier：C/Cap/captain/队长/0 为队长，1–100、t1、tier1 为分档；UID 用于房间匹配高亮。' }}</span></label></div>
            <label>本场图池 · 每行「标签 谱面ID 标题」<textarea v-model="form.pool" aria-label="本场图池 · 每行「标签 谱面ID 标题」" @input="scheduleSetting('pool')" @blur="dirtySettings.has('pool') && scheduleSetting('pool', true)" rows="7" placeholder="HD2 谱面ID 标题" spellcheck="false"></textarea><span class="operator-hint" aria-live="polite">{{ settingMessages.pool }}</span></label>
          </div><p>文字输入停顿后自动同步；无效内容保留在输入框并显示原因，播出继续使用上一次有效设置。名单与图池修改会标为人工资料。</p>
        </details>
        <label v-if="s.match.custom">BP 流程<ControlSelect :value="s.match.bpPreset || ''" aria-label="BP 流程" @change="value => run('set-bp-preset', { value: value || null })"><option value="">按下一动作操作／其他明确规则</option><option value="single-ban-alternate">双方各一次 Ban → 自动交替 Pick（无二轮 Ban）</option></ControlSelect><span class="operator-hint">常规流程直接选择，无需填写整场队列。先 Ban／先 Pick 分开核对。</span></label>
        <details v-if="s.match.custom" class="operator-follow"><summary>本场 BP 规则</summary>
          <p>每行一个动作：ban、pick，后接 red（红队）、blue（蓝队）、ban-first、other-ban、pick-first 或 other-pick。最后可用 alternate 加队伍，表示从该队起交替 Pick；不必逐项编排。引用先手时在 Roll 分别选择先 Ban / 先 Pick。</p>
          <label>BP 顺序<textarea v-model="form.bpRule" aria-label="BP 顺序" rows="8" maxlength="4000" spellcheck="false" placeholder="等待赛事规则；此处没有默认顺序" @input="scheduleSetting('bpRule')" @blur="dirtySettings.has('bpRule') && scheduleSetting('bpRule', true)"></textarea><span class="operator-hint" aria-live="polite">{{ settingMessages.bpRule || '未填写时等待。每队沿用两个 Ban 槽及现有 Ban 校验；TB 单独准备。' }}</span></label>
          <p>开始真实 BP 前可修改规则；开始后保留实际进度，通过现有当前动作／后续顺序纠错或撤销。播出标记不改变 BP 进度。</p>
        </details>
              <div class="setup-match-tools">
                <details class="operator-follow"><summary>可选：后续 BP 顺序 <span>{{ s.queue.length ? `待办 ${s.queue.length} 项` : '未预设' }}</span></summary><p>只用于需要自动跟随已知顺序的比赛。可直接从当前局开始，之前未跟踪的 Ban／Pick 无需补录；这里仅修改后续动作。</p>
                  <div v-for="(row, i) in plan.rows" :key="i" class="operator-plan-row"><label>第 {{ i + 1 }} 项队伍<ControlSelect v-model="row.team" @change="scheduleSetting('plan', true)"><option value="">请选择</option><option value="a">{{ names.a }}</option><option value="b">{{ names.b }}</option></ControlSelect></label><label>动作<ControlSelect v-model="row.kind" @change="scheduleSetting('plan', true)"><option value="">请选择</option><option value="ban">Ban</option><option value="pick">Pick</option></ControlSelect></label><label v-if="row.kind === 'ban'">Ban 槽<ControlSelect v-model="row.slot" @change="scheduleSetting('plan', true)"><option :value="-1">请选择</option><option :value="0">Ban 1</option><option :value="1">Ban 2</option></ControlSelect></label><button @click="plan.rows.splice(i, 1); scheduleSetting('plan', true)">删除第 {{ i + 1 }} 项</button></div>
                  <div class="operator-inline"><button :disabled="plan.rows.length >= 40" @click="plan.rows.push({ team: '', kind: '', slot: -1 }); scheduleSetting('plan', true)">添加一项</button><button @click="plan.rows = s.queue.map(a => ({ team: a.team, kind: a.kind, slot: a.slot ?? -1 }))">载入现有后续动作</button></div><label>核实来源 / 负责人（可选）<input v-model="plan.verifiedBy" maxlength="160" placeholder="可补充本场顺序的来源" @input="scheduleSetting('plan')" @blur="dirtySettings.has('plan') && scheduleSetting('plan', true)"></label><p role="status">{{ settingMessages.plan || '队伍与动作选全后自动生效；核实来源可选。' }}</p>
                </details>
                <details class="desk-management"><summary>管理比赛记录 <span>{{ hasMatchRecords ? '可全部撤销或存档换场' : '存档换场' }}</span></summary><div class="operator-inline">
                  <button :disabled="disabled || !hasMatchRecords" :data-unavailable="connection !== 'synced' || !hasMatchRecords" @click="openClearRecords">全部撤销</button>
                  <button class="operator-reset" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="openInitialize">初始化</button>
                </div></details>
                <button @click="diagnostics = true; settings = false">查看维护详情</button>
              </div>
            </section>
            <section v-show="setupTab === 'game'" id="setup-game" class="setup-panel" role="tabpanel" aria-labelledby="setup-tab-game" tabindex="0">
              <div class="operator-section-head"><h3><Gamepad2 aria-hidden="true" />游戏连接</h3><span class="setup-badge">{{ live?.sources?.tosu === 'simulated' ? '模拟信号' : 'tosu' }}</span></div>
              <div class="setup-game-connection" role="status">
                <Wifi v-if="connection === 'synced' && live?.tosu.status === 'live'" :size="18" aria-hidden="true" /><WifiOff v-else :size="18" aria-hidden="true" />
                <div><strong>{{ setupGameStatus }}</strong>
                  <p v-if="setupRoom" class="setup-room"><span>左队 · <b>{{ setupRoom.teams.left }}</b></span><span>右队 · <b>{{ setupRoom.teams.right }}</b></span></p>
                  <p v-else>{{ setupGameHint }}</p>
                </div>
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
              <div class="setup-follow-head"><h4><Settings2 :size="17" aria-hidden="true" />自动跟随</h4><span>{{ enabledFollows ? `${enabledFollows} / 3 已开启` : '全部关闭' }}</span></div>
              <div class="setup-follow-options" role="group" aria-label="自动跟随">
                <label v-for="option in followOptions" :key="option.key" class="setup-follow-option">
                  <component :is="option.icon" :size="18" aria-hidden="true" />
                  <span><strong>{{ option.label }}</strong><small :id="`follow-${option.key}-description`">{{ option.description }}</small></span>
                  <input v-model="autoForm[option.key]" type="checkbox" role="switch" :aria-label="option.label" :aria-describedby="`follow-${option.key}-description`" @change="scheduleSetting('auto', true)">
                </label>
              </div>
              <p v-if="s.paused || s.incident" class="setup-follow-notice" role="status"><TriangleAlert :size="16" aria-hidden="true" />{{ s.paused ? '播出已暂停，请到比赛现场结束暂停。' : '本局等待核对，请到比赛现场处理。' }}</p>
              <p v-if="settingMessages.auto" class="operator-hint setup-follow-feedback" role="status">{{ settingMessages.auto }}</p>
            </section>
            <section v-show="setupTab === 'obs'" id="setup-obs" class="setup-panel" role="tabpanel" aria-labelledby="setup-tab-obs" tabindex="0">
              <div class="operator-section-head"><h3><Monitor aria-hidden="true" />OBS 与播出画面</h3><span class="setup-badge">{{ obs.unreachable ? '状态待更新' : obs.state?.phase === 'ready' ? '已连接' : '待连接' }}</span></div>
              <ObsSettings :obs="obs" embedded>
                <div class="setup-source-row">
          <label>游戏源比例<ControlSelect v-model="form.source" aria-label="游戏源比例" @change="scheduleSetting('source', true)"><option value="4x3">4:3</option><option value="16x9">16:9</option></ControlSelect><span class="operator-hint" aria-live="polite">{{ settingMessages.source }}</span></label>
                </div>
              </ObsSettings>
            </section>
          </div>
          <aside class="setup-summary" aria-label="本场摘要">
            <h3>本场摘要</h3><h2>{{ s.match.title || '尚未设置标题' }}</h2>
            <div class="setup-versus"><strong>{{ names.a }}</strong><span>vs</span><strong>{{ names.b }}</strong></div>
            <p>{{ stageSummary }}</p><div class="setup-facts"><span>{{ s.match.mode }}</span><span>{{ s.match.source === '4x3' ? '4:3' : '16:9' }}</span><span>图池 {{ s.pool.length }} 张</span></div>
            <details class="setup-preview" open><summary>Overlay 预览</summary><iframe v-if="settings" ref="setupPreview" src="/overlay" title="比赛配置 Overlay 预览" @load="sharePreview"></iframe><a href="/overlay" data-desktop-link="overlay" target="_blank" rel="noopener">打开观众画面 ↗</a></details>
            <div class="setup-attention"><h3><TriangleAlert v-if="setupAttention.length" aria-hidden="true" />{{ setupAttention.length ? '待处理' : '连接状态' }}</h3><ul v-if="setupAttention.length"><li v-for="item in setupAttention" :key="item">{{ item }}</li></ul><p v-else>已收到连接状态，请在 OBS 核对实际播出画面和声音。</p></div>
            <button class="operator-primary" @click="settings = false; diagnostics = false">进入比赛现场 <ArrowRight aria-hidden="true" /></button>
          </aside>
        </div>
      </section>

      <section v-if="diagnostics" class="operator-records" aria-label="维护详情">
        <h2>维护详情</h2><p>连接、原始读数与存储状态供维护人员检查。比赛中无需操作这些字段。</p>
        <dl class="operator-diagnostics"><dt>控制台同步</dt><dd>{{ connection }} · v{{ s.version }}</dd><dt>游戏数据</dt><dd>{{ live?.tosu.status }} · {{ live?.tosu.updatedAt || '尚无有效数据' }}</dd><dt>赛事资料</dt><dd>{{ live?.oclr.status }} · {{ live?.oclr.error || '—' }}</dd><dt>存储</dt><dd>{{ snapshot?.persistence }}</dd><dt>房间 / IPC</dt><dd>{{ live?.tosu.data?.tourney?.teams.left || '—' }} / {{ live?.tosu.data?.tourney?.teams.right || '—' }} · {{ live?.tosu.data?.tourney?.ipcState ?? '—' }}</dd><dt>当前谱面</dt><dd>{{ live?.tosu.data?.beatmap.id ?? '—' }}</dd><dt>自动观察器</dt><dd>{{ live?.note }}</dd></dl>
        <p>未完成真实 osu!tourney / tosu / OBS 时序联调。完整旧快照仍可能被提前计胜；分数一致或稳定都不能证明所有人已结束。日志录制与模拟器由开发维护人员使用。</p>
      </section>
      <template v-if="!settings && !diagnostics">

        <div class="operator-workspace">
          <section class="operator-actions" aria-label="当前画面管理">
            <section class="operator-situation" :class="{ 'operator-situation--attention': situationNeedsAttention }" :data-attention="situationNeedsAttention || undefined" aria-label="当前步骤">
              <div class="operator-situation-top">
                <span class="operator-kicker">当前步骤 · {{ sceneLabels[s.scene as Scene] }}</span>
                <div class="operator-status-pills">
                  <span class="status-pill status-pill--compact" :class="{ 'status-good': connection === 'synced' }" :data-tone="connection === 'synced' ? 'good' : 'danger'">{{ connection === 'synced' ? '本机已同步' : '等待重连' }}</span>
                  <button v-if="gamePillInteractive" type="button" class="status-pill status-pill--compact status-pill--action" :data-tone="gamePillTone" @click="openSetupTab('game')">{{ gamePillLabel }}</button>
                  <span v-else class="status-pill status-pill--compact" :data-tone="gamePillTone">{{ gamePillLabel }}</span>
                  <button v-if="obs.state?.enabled && !obsConnected" type="button" class="status-pill status-pill--compact status-pill--action" data-tone="warn" @click="openSetupTab('obs')">OBS 待连接 →</button>
                </div>
              </div>
              <div class="operator-situation-body">
                <h2>{{ panelHeading }}</h2>
                <p role="status" aria-live="polite">{{ nextStep }}</p>
                <template v-if="roomReview?.entryId">
                  <button v-if="roomReview.stage === 'ready' || roomReview.stage === 'finished'" class="operator-primary" :disabled="disabled" @click="run('confirm-room-map', { kind: roomReview.kind, stage: roomReview.stage, entryId: roomReview.entryId, ifCurrentRoundId: roomReview.roundId })">{{ roomReview.stage === 'finished' ? '确认 ' + roomReview.roomLabel + ' 已结束，核对赛果' : roomReview.kind === 'tb' ? '确认准备决胜图 ' + roomReview.roomLabel : '改为房间当前谱面 ' + roomReview.roomLabel }}</button>
                  <button v-if="tbAlreadyPlayed && roomReview.stage === 'finished' && [1, 2].includes(live?.tosu.data?.tourney?.ipcState ?? -1)" :disabled="disabled" @click="prepareTiebreaker(true)">裁判要求重打，重新准备 TB</button>
                </template>
                <button v-else-if="roomReview" @click="showAdjustments">打开比赛纠错</button>
                <div v-else-if="!scorePanel && !s.warmup && !s.paused && !s.incident && round?.status === 'ranking' && round.resultSource === 'manual-finish'" class="operator-inline">
                  <button v-for="team in (['a', 'b'] as const)" :key="team" :disabled="disabled" @click="recordResult(team, round.id)">记 {{ entry(round.entryId)?.label }} {{ names[team] }} 胜</button>
                  <button v-if="exhibition?.tiedMapPolicy === 'count_as_draw'" :disabled="disabled" @click="recordResult(null, round.id)">记录本图平局</button>
                </div>
                <div v-else-if="situationWinnerReady" class="operator-inline">
                  <template v-for="team in (['a', 'b'] as const)" :key="team">
                    <button v-if="canShowWinner(team)" class="operator-primary" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('winner', { team })">展示 {{ names[team] }} Winner →</button>
                  </template>
                  <button v-if="exhibitionProgress?.draw" class="operator-primary" :disabled="disabled" @click="run('winner', { team: null })">展示表演赛平局 →</button>
                </div>
                <button v-if="(panel === 'mappool' || scorePanel) && snapshot?.canConfirmReplayFinish && round" type="button" :disabled="disabled" @click="confirmReplayFinished(round.id)">裁判确认 {{ entry(round.entryId)?.label }} 重赛已结束</button>
                <p v-if="!s.warmup && !roomReview && round && scorePanel" class="operator-round-context">本局记录 {{ entry(round.entryId)?.label }} · {{ roundStatusLabel(round) }}</p>
              </div>
            </section>
            <section v-if="round && (incidentOpen || s.incident)" id="incident-panel" class="operator-incident" aria-label="现场处理"><div class="operator-section-head"><h3>现场异常处理</h3><button v-if="!s.incident" type="button" class="operator-compact-btn" @click="incidentOpen = false">收起</button></div>
              <div v-if="s.incident" class="operator-incident-status" role="status"><strong>暂不加分 · 等待处理</strong><p>{{ round.resultSource === 'review' ? '成绩尚未确认' : incidentLabels[s.incident.kind] }}</p><p>{{ round.resultSource === 'review' ? '自动计胜后分数仍在变化。已撤回本图自动加分；等全部结束，再核对胜方。' : s.incident.source === 'tosu' ? '观战资料有变化，请核对比赛是否仍在继续。' : s.incident.reason }}</p></div>
              <template v-if="round.status !== 'void'">
                <div class="operator-two">
                  <button v-if="round.status === 'prepared'" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="hold('abort', '比赛开始前卡住或取消，保留原选图')">比赛未能开始</button>
                  <button v-else :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="hold('player-disconnect', '有人卡住，先等全部结束，暂停本图自动加分')">有人卡住，先等一下</button>
                  <button :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="hold('spectator', '直播观战画面异常，比赛可能仍在继续，保留本局记录')">直播画面异常，比赛仍在继续</button>
                </div>
                <div class="operator-inline">
                  <button v-if="s.incident && round.status !== 'ranking'" class="operator-primary" :disabled="disabled || !canContinueRound" :data-unavailable="connection !== 'synced' || !canContinueRound" @click="run('resolve-incident', { reason: incidentNote(round.status === 'prepared' ? '保留原选图，继续等待比赛开始' : '直播员确认观战恢复，继续原局') })">{{ round.status === 'prepared' ? '保留原图，等待重新开始' : '观战已恢复，继续原局' }}</button>
                  <button v-if="round.status !== 'prepared'" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('referee-replay', { reason: incidentNote('裁判已明确要求本图重赛') })">裁判已要求重赛本图</button>
                </div>
                <p v-if="s.incident && round.status !== 'prepared'" class="operator-hint">恢复观战后仍在比赛，可继续原局；若已结束，请在 Playing 面板核对后人工记胜。</p>
                <label>补充说明（可选）<input v-model="incidentReason" maxlength="160" placeholder="无需填写也能处理；重赛会保留原 Pick 与后续 BP"></label>
              </template><p v-else>本次比赛已作废，请等待重新开始。</p>
            </section>
            <section class="operator-now-playing" aria-labelledby="now-playing-heading">
              <h3 id="now-playing-heading" lang="en">Now Playing</h3>
              <p role="status" aria-atomic="true">
                <template v-if="nowPlaying">
                  <strong>{{ nowPlaying.title }}</strong>
                  <span v-if="nowPlaying.difficulty"> · {{ nowPlaying.difficulty }}</span>
                  <span v-if="nowPlaying.slot"> · {{ nowPlaying.slot }}</span>
                </template>
                <template v-else>等待读取客户端谱面</template>
              </p>
            </section>
            <div v-if="s.warmup" class="operator-action-stack">
              <h3>热身实时队分</h3>
              <div class="operator-two"><p>{{ names.a }}<br><strong>{{ teamScore(roomScores?.left) }}</strong></p><p>{{ names.b }}<br><strong>{{ teamScore(roomScores?.right) }}</strong></p></div>
              <p>热身仅影响显示，比赛记录与房间观测继续。可在顶部工具栏关闭 Warm-up，或在右侧切换画面。</p>
            </div>
            <div v-else-if="panel === 'waiting'" class="operator-action-stack">
              <p class="operator-hint">展示完整队伍名单，按 UID 自动高亮 tosu 房间中的选手；未填写 UID 的队员不参与匹配。就绪状态单独由导播确认，不影响名单高亮。</p>
              <div class="operator-two"><div v-for="team in (['a', 'b'] as const)" :key="team" class="operator-team-status" :data-team="team"><h3>{{ names[team] }}</h3><label class="operator-check"><input type="checkbox" :checked="s.ready[team]" :disabled="disabled" :data-unavailable="connection !== 'synced'" @change="run('ready', { team, ready: ($event.target as HTMLInputElement).checked })">已就绪</label></div></div>
              <div class="operator-inline"><button @click="openSetupTab('match')">核对队伍名单</button><button class="operator-primary" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="display('roll')">开始 Roll →</button></div>
            </div>
            <div v-else-if="panel === 'roll'" class="operator-action-stack">
              <div class="operator-two"><label>{{ names.a }} Roll<input v-model="rollForm.a" type="number" min="0" step="1" @input="scheduleSetting('roll-a')" @blur="dirtySettings.has('roll-a') && scheduleSetting('roll-a', true)"></label><label>{{ names.b }} Roll<input v-model="rollForm.b" type="number" min="0" step="1" @input="scheduleSetting('roll-b')" @blur="dirtySettings.has('roll-b') && scheduleSetting('roll-b', true)"></label></div>
              <div :class="{ 'operator-three': !exhibition, 'operator-two': !!exhibition }">
                <label v-for="[field, label] in rollFields" :key="field">{{ label }}<ControlSelect v-model="rollForm[field]" @change="scheduleSetting(rollSetting(field), true)"><option value="">未确认</option><option value="a">{{ names.a }}</option><option value="b">{{ names.b }}</option></ControlSelect></label>
              </div>
              <p role="status" class="operator-hint">{{ rollStatus }}</p>
              <button v-if="s.roll.pickFirst && (exhibition || s.roll.banFirst)" class="operator-primary" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('bp')">{{ exhibition ? '进入图池' : '进入图池 / BP' }} →</button>
              <p v-if="exhibition" class="operator-hint">如裁判安排 Ban，在图池点击相应队伍的 Ban。</p>
            </div>
            <div v-else-if="panel === 'mappool'" class="operator-action-stack">
              <div class="operator-section-head"><h3>本场图池</h3>
                <div class="operator-inline">
                  <button v-if="lastBp?.canRetract" type="button" class="operator-compact-btn" :disabled="disabled" @click="run('retract-bp', { actionId: lastBp.actionId, selectionId: lastBp.selectionId })">撤回上步 BP</button>
                  <button v-if="canSkipCurrentBan && s.action" type="button" class="operator-compact-btn" :disabled="disabled" @click="run('skip-ban', { actionId: s.action.id, reason: note('已核实本次空 Ban') })">{{ names[s.action.team] }} 空 Ban</button>
                  <button type="button" :disabled="disabled || poolRecordingBlocked && !poolSelection" :aria-expanded="!!poolAnchor && !poolSelection" @click="openPoolMenu($event)">先选动作</button>
                </div>
              </div>
              <div v-if="armedAction && s.poolChoice && !s.bp?.stopped" class="operator-armed-banner" :data-team="s.poolChoice.team" role="status">
                <span>已选【{{ names[s.poolChoice.team] }} {{ s.poolChoice.kind === 'ban' ? 'Ban' : 'Pick' }}】— 请在下方点击要记录的谱面，或等待房间换图</span>
                <button type="button" class="operator-armed-cancel" @click="armedAction = ''">退出点图模式</button>
              </div>
              <button v-if="tb?.eligible || tb?.active || tbAlreadyPlayed" class="operator-tiebreaker" :class="{ 'operator-primary': !!tb?.canPrepare && !tb?.active }" :aria-pressed="!!tb?.active" :disabled="disabled || tbAlreadyPlayed || !tb?.canPrepare || tbEntries.length !== 1 || !!tb.active" :title="tbButtonHint" @click="prepareTiebreaker()">TieBreaker · 准备决胜图</button>
              <div class="operator-pool" :data-armed-team="armedAction && s.poolChoice && !s.bp?.stopped ? s.poolChoice.team : undefined" aria-label="本场图池"><button v-for="e in s.pool" :key="e.id" :data-mod="e.mod" :style="modColorStyle(e.mod)" :data-team="poolCardView(e.id).team" :data-map-state="poolCardView(e.id).state" :aria-expanded="!!poolAnchor && poolEntryId === e.id" :aria-controls="poolEntryId === e.id ? 'map-actions' : undefined" :title="e.title || `谱面 ${e.beatmapId}`" :disabled="disabled" @click="choosePoolMap(e.id, $event)"><strong>{{ e.label }}</strong><span>{{ e.title || `谱面 ${e.beatmapId}` }}</span><small v-if="poolCardView(e.id).badge" class="operator-pool-badge">{{ poolCardView(e.id).badge }}</small></button></div>
              <MapActionPopover v-if="poolAnchor" :anchor="poolAnchor" @dismiss="closePoolMenu">
                <strong id="map-title">{{ poolSelection ? poolSelection.label + ' · ' + (poolSelection.title || poolSelection.beatmapId) : '选择本次 BP 动作' }}</strong>
                <template v-if="poolSelection?.mod === 'TB'">
                  <p>{{ tbButtonHint }}</p>
                  <button :disabled="disabled || tbAlreadyPlayed || !tb?.canPrepare || tbEntries.length !== 1 || !!tb.active" @click="prepareTiebreaker(); closePoolMenu()">准备决胜图</button>
                </template>
                <template v-else-if="poolSelection">
                  <button v-if="recommendedAction" type="button" class="operator-bp-featured" :data-team="recommendedAction.team" :disabled="disabled || poolRecordingBlocked" @click="choosePoolAction(recommendedAction.team, recommendedAction.kind)">
                    <span class="operator-bp-badge">当前顺位</span>
                    <strong>{{ names[recommendedAction.team] }} {{ recommendedAction.kind === 'ban' ? 'Ban（禁用）' : 'Pick（选作本局）' }} {{ poolSelection.label }}</strong>
                  </button>
                  <span v-if="recommendedAction" class="operator-popover-divider">手动指定其他动作</span>
                  <div class="operator-bp-buttons"><template v-for="team in (['a','b'] as const)" :key="team">
                    <button v-for="kind in alternatePoolActions(team)" :key="kind" type="button" :data-team="team" :data-kind="kind" :disabled="disabled || poolRecordingBlocked" @click="choosePoolAction(team, kind)">
                      <span>{{ names[team] }} {{ kind === 'ban' ? 'Ban' : 'Pick' }}</span>
                      <small>{{ kind === 'ban' ? '禁用谱面' : '选作本局' }}</small>
                    </button>
                  </template></div>
                  <p v-if="poolRecordingBlocked">当前无法记录 Ban/Pick。播出标记可在下方折叠区修改。</p>
                </template>
                <template v-else>
                  <div class="operator-bp-buttons"><template v-for="team in (['a','b'] as const)" :key="team">
                    <button v-for="kind in (['pick','ban'] as const)" :key="kind" type="button" :data-team="team" :data-kind="kind" :data-recommended="isRecommendedAction(team, kind) || undefined" :class="{ 'operator-bp-recommended': isRecommendedAction(team, kind) }" :disabled="disabled || poolRecordingBlocked" @click="choosePoolAction(team, kind)">
                      <span>{{ names[team] }} {{ kind === 'ban' ? 'Ban' : 'Pick' }}</span>
                      <span v-if="isRecommendedAction(team, kind)" class="operator-bp-badge">当前顺位</span>
                    </button>
                  </template></div>
                  <button v-if="canSkipCurrentBan && s.action" type="button" :disabled="disabled" @click="run('skip-ban', { actionId: s.action.id, reason: note('已核实本次空 Ban') }); closePoolMenu()">确认 {{ names[s.action.team] }} 本轮空 Ban</button>
                  <p v-if="poolRecordingBlocked">当前无法记录 Ban/Pick。播出标记可在下方折叠区修改。</p>
                </template>
                <p v-if="error" role="alert">{{ error }}</p>
              </MapActionPopover>
              <p v-if="!s.pool.length">还没有图池，请在本场设置选择真实资料。</p>
              <details><summary>图池阶段跳转与纠错 <span>阶段 / 真实 Ban / 画面角标</span></summary>
              <div v-if="s.bp" class="operator-bp-phases desk-phase-jump" role="group" aria-label="跳转禁选阶段">
                <strong>跳到阶段</strong>
                <button v-for="(phase, index) in availableBpPhases" :key="phase.id" type="button"
                  :aria-pressed="bpPhase === phase.id"
                  :disabled="bpPhaseDisabled || index < availableBpPhases.findIndex(item => item.id === bpPhase)"
                  @click="jumpBpPhase(phase.id)">{{ phase.label }}</button>
              </div>
                <p class="operator-hint">{{ s.bp?.waiting || (bpPhaseDisabled ? '请先确认先手或当前 BP 动作，并结束暂停或异常处理。' : '跳转会重建后续顺序，可用撤销返回。') }}</p>
                <div class="operator-inline">
                  <button type="button" @click="showBanCorrection">修改真实 Ban 1 / Ban 2 →</button>
                </div>
                <details class="operator-subdetails">
                  <summary>仅覆盖画面角标（不改比赛记录）</summary>
                  <label>选择谱面<ControlSelect v-model="markEntryId"><option value="">选择谱面</option><option v-for="e in s.pool.filter(e => e.mod !== 'TB')" :key="e.id" :value="e.id">{{ e.label }} · {{ e.title || e.beatmapId }}</option></ControlSelect></label>
                  <div class="operator-inline"><template v-for="team in (['a','b'] as const)" :key="team"><button v-for="status in (['banned','picked'] as const)" :key="status" type="button" :disabled="disabled || !markEntryId" @click="markPool(status, team)">标记 {{ names[team] }} {{ status === 'banned' ? 'Ban' : 'Pick' }}</button></template>
                  <button type="button" :disabled="disabled || !markEntryId" @click="markPool('open', null)">清除该图标记</button>
                  <button type="button" class="operator-reset operator-push-end" :disabled="disabled || !hasPoolMarks" @click="clearPoolMarksDialog?.showModal()">清除所有播出标记</button></div>
                </details>
              </details>
            </div>
            <div v-else-if="scorePanel" class="operator-action-stack">
              <p v-if="exhibition?.series?.type === 'fixed_maps'">已完成 {{ exhibitionProgress?.played }} / {{ exhibition.series.count }} 图（含已记录的平局）。</p>
              <p v-if="exhibition && !exhibition.autoResults">本场请按裁判核对的结果人工记分。</p>
              <section class="operator-live-scores" aria-label="本图实时队分">
                <h3>{{ live?.tosu.data?.tourney?.ipcState === 4 ? '本图结算总分' : '本图实时队分' }}</h3>
                <div class="operator-two operator-score-tiles">
                  <div class="operator-score-tile" data-team="a"><span>{{ names.a }}</span><strong>{{ teamScore(roomScores?.left) }}</strong></div>
                  <div class="operator-score-tile" data-team="b"><span>{{ names.b }}</span><strong>{{ teamScore(roomScores?.right) }}</strong></div>
                </div>
                <p class="operator-hint" aria-live="polite">{{ roomScoreHint }}</p>
              </section>
              <details v-if="resultRound" id="manual-result" class="operator-result" :class="{ 'operator-result--primary': resultNeedsConfirm }" :key="resultRound + round?.status" :open="resultNeedsConfirm">
                <summary>{{ resultNeedsConfirm ? '待确认赛果 · 选择本图胜方' : '核对后人工记录赛果' }}</summary>
                <label>本图<ControlSelect v-model="resultRound"><option v-for="r in s.rounds.filter(needsResult)" :key="r.id" :value="r.id">{{ entry(r.entryId)?.label }} · {{ roundStatus[r.status] }}{{ r.id !== s.currentRoundId ? '（上一局）' : '' }}</option></ControlSelect></label>
                <div class="operator-two operator-win-actions"><button v-for="team in (['a', 'b'] as const)" :key="team" class="operator-win-btn" :data-team="team" :disabled="disabled || !resultRound" :data-unavailable="connection !== 'synced' || !resultRound" @click="recordResult(team)">记{{ recordingPrevious ? '上一局' : '本图' }} {{ names[team] }} 胜</button></div>
                <button v-if="resultMayDraw" :disabled="disabled" @click="recordResult(null)">记录本图平局</button>
                <p class="operator-hint">按实际赛果记录，计错可撤回或修正。</p>
              </details>
              <section v-if="latestResult" class="operator-latest-result" aria-label="上一局赛果">
                <div class="operator-latest-bar">
                  <span class="operator-latest-summary">本图 <strong>{{ entry(latestResult.entryId)?.label }}</strong> 已记【{{ latestResult.winner ? names[latestResult.winner] + ' 胜' : '平局' }}】（{{ latestResult.resultSource === 'tosu' ? '自动' : '人工' }}）</span>
                  <div class="operator-latest-actions">
                    <template v-for="team in (['a', 'b'] as const)" :key="team"><button v-if="latestResult.winner !== team" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('correct-result', { roundId: latestResult.id, winner: team, reason: '直播员核对后修正本图赛果' })">改为 {{ names[team] }} 胜</button></template>
                    <button v-if="latestResult.winner && exhibition?.tiedMapPolicy === 'count_as_draw'" :disabled="disabled" @click="run('correct-result', { roundId: latestResult.id, winner: null, reason: '直播员核对后修正本图为平局' })">改为平局</button>
                    <button :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('retract-result', { roundId: latestResult.id, reason: '直播员撤回本图赛果，等待核对' })">撤回本图赛果</button>
                  </div>
                </div>
                <p class="operator-hint">{{ latestResult.resultSource === 'tosu' ? '自动记录；若成绩仍有变化会转为等待核对。发现胜方错误可立即修正。' : '人工记录优先，旧数据不会覆盖。' }}</p>
              </section>
              <details class="operator-series-edit"><summary>校正系列比分</summary>
                <div class="operator-two">
                  <div v-for="team in (['a', 'b'] as const)" :key="team" class="operator-stepper-field" :data-team="team">
                    <label :for="`series-${team}-input`">{{ names[team] }} 赢图</label>
                    <div class="operator-stepper">
                      <button type="button" :aria-label="`${names[team]} 赢图减一`" :disabled="disabled || correctedScore[team] <= 0" :data-unavailable="connection !== 'synced' || correctedScore[team] <= 0" @click="stepSeriesScore(team, -1)">−</button>
                      <input :id="`series-${team}-input`" v-model.number="correctedScore[team]" :aria-label="`${names[team]} 赢图`" :aria-describedby="`series-${team}-status`" type="number" min="0" :max="target" step="1" required @input="scheduleSetting(`series-${team}`, true)">
                      <button type="button" :aria-label="`${names[team]} 赢图加一`" :disabled="disabled || correctedScore[team] >= target" :data-unavailable="connection !== 'synced' || correctedScore[team] >= target" @click="stepSeriesScore(team, 1)">＋</button>
                    </div>
                    <span :id="`series-${team}-status`" class="operator-hint" aria-live="polite">{{ settingMessages[`series-${team}`] }}</span>
                  </div>
                </div>
                <p class="operator-hint">修改即生效，作为系列比分校正保留；裁判要求重赛也不会自动撤回。若裁判判本图胜方，请使用上方“记本图胜”，重赛会撤回该图贡献。</p>
              </details>
              <button v-if="round?.status === 'prepared' && !roomReview" :disabled="disabled || !!s.incident || !!s.action" :data-unavailable="connection !== 'synced' || !!s.incident || !!s.action" @click="run('start')">手动标记本局已开始</button>
              <details v-if="round?.status === 'playing'"><summary>本图已结束，游戏仍显示进行中</summary><button :disabled="disabled || s.paused" @click="run('finish-round', { roundId: round.id })">本图已结束，继续 BP（暂不计胜）</button></details>
              <template v-for="team in (['a', 'b'] as const)" :key="team"><button v-if="canShowWinner(team) && !situationWinnerReady" class="operator-primary" :disabled="disabled || !!s.incident" :data-unavailable="connection !== 'synced' || !!s.incident" @click="run('winner', { team })">展示 {{ names[team] }} Winner</button></template>
              <button v-if="exhibitionProgress?.draw && !situationWinnerReady" class="operator-primary" :disabled="disabled || !!s.incident" @click="run('winner', { team: null })">展示表演赛平局</button>
            </div>
            <div v-else-if="panel === 'victory'" class="operator-action-stack"><h3>{{ s.winner ? names[s.winner] : exhibitionProgress?.draw && s.phase === 'winner' ? '表演赛平局' : '胜方待确认' }} · {{ series.a }} : {{ series.b }}</h3>
              <p v-if="s.winnerPending" role="status" aria-live="polite" class="operator-hint">{{ winnerRemainingSeconds > 0 ? `已进入 Winner，将在 ${winnerRemainingSeconds} 秒后自动确认 ${names[s.winnerPending.team]} 为胜方。` : '倒计时结束，正在确认胜方…' }}</p>
              <button v-if="s.winnerPending" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('cancel-winner')">取消自动确认</button>
              <button v-for="team in (['a', 'b'] as const)" :key="team" :disabled="disabled || !!s.incident || !canShowWinner(team)" :data-unavailable="connection !== 'synced' || !!s.incident || !canShowWinner(team)" @click="run('winner', { team })">确认 {{ names[team] }} 为胜方</button>
              <button v-if="exhibitionProgress?.draw" :disabled="disabled || !!s.incident" @click="run('winner', { team: null })">确认表演赛平局</button><button :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="openInitialize">存档并准备下一场</button></div>
            <div v-else-if="panel === 'pause'" class="operator-action-stack">
              <div class="operator-three" role="group" aria-label="暂停类型">
                <button type="button" :aria-pressed="s.paused && s.pauseType === 'normal'" :disabled="disabled" @click="run('pause', { kind: 'normal' })">普通暂停</button>
                <button type="button" :aria-pressed="s.paused && s.pauseType === 'technical'" :disabled="disabled" @click="run('pause', { kind: 'technical' })">技术暂停</button>
                <button type="button" :aria-pressed="s.paused && s.pauseType === 'tactical'" :disabled="disabled" @click="run('pause', { kind: 'tactical' })">战术暂停</button>
              </div>
              <div class="operator-two operator-pause-cards">
                <section class="operator-pause-box" aria-label="暂停倒计时">
                  <h3>暂停倒计时</h3>
                  <div class="operator-two">
                    <label>分<input v-model.number="pauseForm.minutes" type="number" min="0" max="60" step="1" @keydown.enter.prevent="startPauseTimer"></label>
                    <label>秒<input v-model.number="pauseForm.seconds" type="number" min="0" max="59" step="1" @keydown.enter.prevent="startPauseTimer"></label>
                  </div>
                  <p role="status" aria-live="polite" class="operator-hint">{{ pauseTimerHint }}</p>
                  <div class="operator-inline">
                    <button type="button" :disabled="disabled || !pauseInputValid" :data-unavailable="connection !== 'synced' || !pauseInputValid" @click="startPauseTimer">{{ pauseTimer ? '重新计时' : '开始倒计时' }}</button>
                    <button v-if="pauseTimer" type="button" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="clearPauseTimer">清除</button>
                  </div>
                </section>
                <section class="operator-pause-box" aria-label="即将开始">
                  <h3>即将开始（10 秒返场）</h3>
                  <p role="status" aria-live="polite" class="operator-hint">{{ resumeAt ? `将在 ${resumeRemainingSeconds} 秒后自动返回 ${sceneLabels[s.returnScene as Scene] || '原画面'}。` : '现场就绪后点此开始 10 秒倒计时，到点自动返场。' }}</p>
                  <button type="button" :disabled="disabled || !!resumeAt || !s.returnScene" :data-unavailable="connection !== 'synced' || !!resumeAt || !s.returnScene" @click="startResumeSoon">启动 10 秒即将开始</button>
                </section>
              </div>
              <button class="operator-primary" :disabled="disabled || !s.returnScene" :data-unavailable="connection !== 'synced' || !s.returnScene" @click="run('resume')">返回 {{ sceneLabels[s.returnScene as Scene] || '原画面' }}</button>
            </div>
          </section>
          <aside class="operator-side">
            <section class="operator-preview">
              <div class="operator-section-head">
                <h2>{{ obsConnected ? 'OBS 节目画面' : 'Overlay 预览' }}</h2>
                <div class="operator-preview-badges">
                  <span v-if="!obsConnected && s.warmup" class="status-pill status-pill--compact" data-tone="warn">热身显示</span>
                  <span v-if="!obsConnected && s.paused" class="status-pill status-pill--compact" data-tone="warn">已暂停</span>
                  <span v-if="!obsConnected && s.sceneOverride && !s.paused" class="status-pill status-pill--compact" data-tone="warn">手动保持画面</span>
                  <span class="operator-scene-tag">{{ obsConnected ? obs.state?.program : sceneLabels[s.scene as Scene] }}</span>
                </div>
              </div>
              <div ref="programArea">
                <div v-if="obsConnected" class="operator-program-frame">
                  <img v-if="programImage" :key="obs.state?.programRevision" :src="programImage" :alt="`OBS 节目场景 · ${obs.state?.program}`">
                  <span v-else>{{ programMessage }}</span>
                </div>
                <iframe v-else ref="preview" src="/overlay" title="Overlay 预览" @load="sharePreview"></iframe>
              </div>
              <div v-if="obs.state?.enabled" class="operator-inline operator-program-status">
                <template v-if="obsConnected">
                  <span>{{ streamLabel }}</span><span>{{ recordLabel }}</span>
                  <button v-if="obs.canReturn" :disabled="!!obs.pending" @click="obs.act('return')">切回当前比赛布局</button>
                </template>
                <span v-else role="status">{{ obs.status }}</span>
                <span v-if="obs.error || obs.state.error" class="operator-error" role="alert">{{ obs.error || obs.state.error }}</span>
              </div>
              <nav class="operator-scenes" aria-label="一键切换播出画面">
                <div class="operator-scenes-head">
                  <span>播出画面切换 · Alt+1 至 Alt+5</span>
                  <small v-if="round?.status === 'playing' && s.scene === 'playing'">点击会直接切走观众视角；仅改记录请点「比赛纠错」</small>
                </div>
                <button v-for="([scene, label], i) in scenes" :key="scene" :class="{ 'operator-scene-ready': scene === 'victory' && winnerSceneReady }" :title="scene === 'victory' ? winnerSceneTitle : undefined" :disabled="disabled" :data-unavailable="connection !== 'synced'" :aria-pressed="s.scene === scene" @click="display(scene)"><kbd class="operator-kbd" aria-hidden="true">Alt+{{ i + 1 }}</kbd><span>{{ label }}</span></button>
              </nav>
            </section>
            <section v-if="!s.warmup && !exhibition" class="operator-ex-card" aria-label="EX 常用操作">
              <div class="operator-ex-mode" role="group" aria-label="本图 EX 开启方" aria-describedby="ex-quick-hint">
                <span>本图 EX</span>
                <button :aria-pressed="!s.ex.team" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="setExTeam(null)">关闭 EX</button>
                <button v-for="team in (['a', 'b'] as const)" :key="team" :data-team="team" :aria-pressed="s.ex.team === team" :aria-label="`${names[team]} 开启 EX`" :disabled="disabled || exUnavailable(team)" :data-unavailable="connection !== 'synced' || exUnavailable(team)" :title="s.ex.remaining[team] <= 0 && s.ex.team !== team ? '该队没有 EX 剩余次数' : exHint" @click="setExTeam(team)">{{ names[team] }} {{ s.ex.team === team ? '已开 EX' : '开启 EX' }}</button>
              </div>
              <div class="operator-ex-counters" role="group" aria-label="EX 剩余次数">
                <span>剩余次数</span><div v-for="team in (['a', 'b'] as const)" :key="team" class="operator-ex-team" :data-team="team"><strong>{{ names[team] }}</strong><button :aria-label="`${names[team]} EX 次数减一`" :disabled="disabled || s.ex.remaining[team] <= 0" :data-unavailable="connection !== 'synced' || s.ex.remaining[team] <= 0" @click="adjustExCount(team, -1)">−</button><output :aria-label="`${names[team]} EX 剩余次数`">{{ s.ex.remaining[team] }}</output><button :aria-label="`${names[team]} EX 次数加一`" :disabled="disabled || s.ex.remaining[team] >= 2" :data-unavailable="connection !== 'synced' || s.ex.remaining[team] >= 2" @click="adjustExCount(team, 1)">＋</button></div>
              </div>
              <p id="ex-quick-hint" class="operator-hint">{{ exHint }}</p>
            </section>
            <section class="operator-recording-card">
              <ObsRecording :obs="obs" :match-id="s.id" />
            </section>
          </aside>
        </div>
        <details id="manual-adjustments" class="operator-records" :open="adjustments" @toggle="adjustments = ($event.target as HTMLDetailsElement).open">
          <summary>比赛纠错 · 谱面 / BP / Ban / 先手 / EX / 比分</summary><div class="operator-inline"><button v-if="resultRound" @click="showManualResult">到 Playing 管理比分</button></div><p>每项只修改对应内容，可用顶部“撤销上一项”恢复。当前系列比分 {{ series.a }} : {{ series.b }}。</p><label>调整补充说明（可选）<input v-model="reason" maxlength="160" placeholder="不填写时自动记录操作原因"></label>
          <div class="operator-manual-grid">
            <section><h3>当前谱面与 Pick 方</h3><label>谱面<ControlSelect v-model="mapForm.entryId" :disabled="!canHandleRound" @change="scheduleSetting('round', true)"><option value="">选择要改成的谱面</option><option v-for="e in s.pool" :key="e.id" :value="e.id">{{ e.label }} · {{ e.title || e.beatmapId }}</option></ControlSelect></label><label v-if="entry(mapForm.entryId)?.mod !== 'TB'">Pick 方<ControlSelect v-model="mapForm.pickedBy" :disabled="!canHandleRound" @change="scheduleSetting('round', true)"><option value="a">{{ names.a }}</option><option value="b">{{ names.b }}</option></ControlSelect></label><p class="operator-hint" role="status">{{ settingMessages.round || '修改后立即生效，保留同一局身份与自动流程。' }}</p><p class="operator-hint">保留同一轮记录。已计胜的图先撤回，再调整。</p><button :disabled="disabled || !round || round.status === 'recorded'" :data-unavailable="connection !== 'synced' || !round || round.status === 'recorded'" @click="run('void-round', { reason: note('直播员作废当前选图，重新安排 BP') })">作废当前选图，重新 BP</button></section>
            <section><h3>当前 BP 动作</h3><div class="operator-two"><label>队伍<ControlSelect v-model="actionForm.team" @change="scheduleSetting('action', true)"><option value="">请选择</option><option value="a">{{ names.a }}</option><option value="b">{{ names.b }}</option></ControlSelect></label><label>动作<ControlSelect v-model="actionForm.kind" @change="scheduleSetting('action', true)"><option value="">请选择</option><option value="ban">Ban</option><option value="pick">Pick</option></ControlSelect></label></div><label v-if="actionForm.kind === 'ban'">Ban 槽<ControlSelect v-model="actionForm.slot" @change="scheduleSetting('action', true)"><option :value="-1">请选择</option><option :value="0">Ban 1</option><option :value="1">Ban 2</option></ControlSelect></label><p class="operator-hint" role="status">{{ settingMessages.action || '队伍与动作选全后立即生效，不改变后续顺序。' }}</p><div class="operator-inline"><button :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('set-action', { action: null })">取消当前动作</button><button :disabled="disabled || !!s.incident" :data-unavailable="connection !== 'synced' || !!s.incident" @click="run('bp')">手动回到 BP 操作</button></div><p class="operator-hint">只改当前动作，不猜测或重排后续顺序。</p></section>
            <section id="real-ban-section"><h3>真实 Ban 记录</h3>
              <p class="operator-hint">直接修改对应队伍的 Ban 1／Ban 2，选后立即同步；其他 Ban、当前局与后续顺序保留。</p>
              <div v-for="team in (['a', 'b'] as const)" :key="team" class="operator-ban-group" :data-team="team">
                <strong>{{ names[team] }}</strong>
                <div v-for="(_, index) in s.bans[team]" :key="index" class="operator-ban-slot">
                  <label>Ban {{ index + 1 }}
                    <ControlSelect :value="banSlotValue(team, index)" :aria-label="`${names[team]} Ban ${index + 1}`" :disabled="disabled" @change="correctBan(team, index, $event)">
                      <option value="unknown">未确认</option><option value="empty">空 Ban</option>
                      <option v-for="e in banOptions(team, index)" :key="e.id" :value="`map:${e.id}`">{{ e.label }} · {{ e.title || e.beatmapId }}</option>
                    </ControlSelect>
                  </label>
                  <p v-if="banMessages[`${team}:${index}`]" class="operator-hint" role="status">{{ banMessages[`${team}:${index}`] }}</p>
                </div>
              </div>
              <p class="operator-hint">已选用／已打的谱面、其他 Ban 槽位的谱面及 TB 不可选。同队 HD／HR／DT 不能重复 Ban，NM／FM 可重复。</p>
            </section>
            <section><h3>Roll 与先手修正</h3><label v-for="[field, label] in rollFields" :key="field">{{ label }}<ControlSelect v-model="rollForm[field]" @change="scheduleSetting(rollSetting(field), true)"><option value="">未确认</option><option value="a">{{ names.a }}</option><option value="b">{{ names.b }}</option></ControlSelect></label>
              <p class="operator-hint" role="status">{{ rollStatus }}</p></section>
            <section v-if="!exhibition"><h3>EX 剩余次数修正</h3><p class="operator-hint">本图开启／关闭请使用「本图 EX」。</p><div class="operator-two"><label>{{ names.a }} 剩余<input v-model.number="exForm.a" type="number" min="0" max="2" @input="scheduleSetting('ex-a')" @blur="dirtySettings.has('ex-a') && scheduleSetting('ex-a', true)"><span class="operator-hint" role="status">{{ settingMessages['ex-a'] }}</span></label><label>{{ names.b }} 剩余<input v-model.number="exForm.b" type="number" min="0" max="2" @input="scheduleSetting('ex-b')" @blur="dirtySettings.has('ex-b') && scheduleSetting('ex-b', true)"><span class="operator-hint" role="status">{{ settingMessages['ex-b'] }}</span></label></div><p class="operator-hint">修改后自动同步，无需保存；不推定实际上场名单。</p></section>

          </div>
          <section class="operator-rounds-correction"><h3>逐局赛果修正</h3><div v-for="r in s.rounds.filter(r => r.status === 'recorded')" :key="r.id" class="operator-round-record"><span>{{ entry(r.entryId)?.label }} · {{ r.winner ? names[r.winner] + ' 胜' : '平局' }} · {{ r.resultSource === 'tosu' ? '自动' : '人工' }}</span><div class="operator-inline">
            <template v-for="team in (['a', 'b'] as const)" :key="team"><button v-if="r.winner !== team" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('correct-result', { roundId: r.id, winner: team, reason: note('直播员核对后修正本图赛果') })">改为 {{ names[team] }} 胜</button></template>
            <button v-if="r.winner && exhibition?.tiedMapPolicy === 'count_as_draw'" :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('correct-result', { roundId: r.id, winner: null, reason: note('直播员核对后修正本图为平局') })">改为平局</button>
            <button :disabled="disabled" :data-unavailable="connection !== 'synced'" @click="run('retract-result', { roundId: r.id, reason: note('直播员撤回本图赛果，等待核对') })">撤回本图赛果</button>
          </div></div><p v-if="!s.rounds.some(r => r.status === 'recorded')" class="operator-hint">尚无已计胜的单局记录。</p></section>
        </details>
        <details class="operator-records"><summary>最近操作记录</summary><ol class="operator-history"><li v-for="item in [...s.history].reverse().slice(0, 40)" :key="item.id"><time>{{ operationTime(item.at) }}</time><span>{{ item.message }}</span><b>{{ item.source === 'tosu' ? '自动' : '人工' }}</b></li><li v-if="!s.history.length">尚无操作记录</li></ol></details>
      </template>
    </template>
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
        <p>当前比赛会先存档。误操作可用“撤销上一项”恢复。</p>
        <div class="operator-initialize-actions"><button type="button" autofocus @click="initializeDialog?.close()">取消</button><button type="submit" class="operator-reset" :disabled="disabled" :data-unavailable="connection !== 'synced'">清空并重新设置</button></div>
        <p class="operator-initialize-error" role="alert">{{ initializeError }}</p>
      </form>
    </dialog>
    <dialog ref="clearPoolMarksDialog" class="operator-initialize-dialog" aria-labelledby="clear-pool-marks-title" aria-describedby="clear-pool-marks-description">
      <form @submit.prevent="clearAllPoolMarks">
        <h2 id="clear-pool-marks-title">清除所有播出标记？</h2>
        <p id="clear-pool-marks-description">清除图池中所有 Ban、Pick 和胜方角标。比赛记录会保留，可撤销此次操作。</p>
        <div class="operator-initialize-actions">
          <button type="button" autofocus @click="clearPoolMarksDialog?.close()">取消</button>
          <button type="submit" class="operator-reset" :disabled="disabled || !hasPoolMarks">确认清除</button>
        </div>
      </form>
    </dialog>
    <dialog ref="clearRecordsDialog" class="operator-initialize-dialog" aria-labelledby="clear-records-title" aria-describedby="clear-records-description" @cancel="clearRecordsError = ''">
      <form @submit.prevent="clearAllRecords">
        <h2 id="clear-records-title">撤销全部比赛记录？</h2>
        <p id="clear-records-description">Roll、Ban/Pick、逐局赛果、系列比分、EX、暂停与画面覆盖都会清空，回到开场等待。</p>
        <p><strong>保留</strong>本场队伍、名单、图池、标题、阶段、人数、比例和自动跟随设置。</p>
        <p>此前操作记录会清空，只保留本次“全部撤销”；误操作可用“撤销上一项”恢复一次。</p>
        <div class="operator-initialize-actions"><button type="button" autofocus @click="clearRecordsDialog?.close()">取消</button><button type="submit" class="operator-reset" :disabled="disabled" :data-unavailable="connection !== 'synced'">全部撤销</button></div>
        <p class="operator-initialize-error" role="alert">{{ clearRecordsError }}</p>
      </form>
    </dialog>
  </main>
</template>
