import { computed, inject, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, watch, type InjectionKey } from 'vue';
import { banLabel, changeBan, changeField, derive, mapIcons, mapLabels, mapMods, normalizeScene, parseLocation, scenes, serializeState, teamNames, urlKeys, type Field, type RosterMember, type Team, type Scene } from './model';
import { useSession } from './session';
import { useMotionReady } from './motion';
import { poolDisplay, poolWinner } from './poolDisplay';
import { liveBeatmap, livePlayingMap, liveRoom, liveRoomChat, liveTeamScores, playingPickTeam, resultTeamScores } from './liveScores';
import { retainRankingScores, type RankingScoreHold } from './rankingScoreHold';
import { matchFormat } from './matchFormat';
import { formatTeamScore } from './scoreFormat';
import { presentMatchChat } from './matchChat';
import { mapParameterMode } from './mapParameters';
import { buildDemoRecapRounds, buildRecapRounds, isChampionshipRound } from './victoryDisplay';
import { currentPoolEntry } from '../src/playing-layout.js';
import { displayRoster, observedRoomPlayers, playingRoster } from './rosterDisplay';
import { usePrismSceneTransition } from './usePrismTransition';

export function createOverlay(shared = false) {
  const state = reactive(parseLocation(shared ? '' : location.search, shared ? '' : location.hash));
  const sessionClient = shared ? useSession() : null;
  const session = computed(() => sessionClient?.snapshot.value?.session || null);
  // The pause countdown is an absolute deadline from the local session service;
  // tick locally only while it exists, so the shared output stays cheap.
  const clock = ref(Date.now());
  let pauseClockTimer: ReturnType<typeof setInterval> | undefined;
  if (shared) pauseClockTimer = setInterval(() => {
    if (session.value?.scene === 'pause' && (session.value?.pauseTimer || session.value?.resumeAt)) clock.value = Date.now();
  }, 250);
  watch(() => [session.value?.pauseTimer, session.value?.resumeAt], () => { clock.value = Date.now(); });
  onUnmounted(() => clearInterval(pauseClockTimer));
  const motionScope = computed(() => shared ? `${session.value?.id}:${sessionClient?.presentationEpoch.value}:${sessionClient?.connection.value}` : 'demo');
  const motionReady = useMotionReady(motionScope);
  if (shared) watch(session, s => {
    state.clean = true; state.seriesA = s?.series.a ?? null;
    state.seriesB = s?.series.b ?? null;
    if (!s) return;
    state.scene = normalizeScene(s.scene); state.mode = s.match.mode; state.source = s.match.source; state.stage = s.match.stage;
    state.pickFirst = s.roll.pickFirst || 'unknown'; state.banFirst = s.match.stage === 'exhibition' ? 'unknown' : s.roll.banFirst || 'unknown';
    state.pauseType = s.pauseType; state.exTeam = s.ex.team || 'none'; state.exA = s.ex.remaining.a; state.exB = s.ex.remaining.b;
    const entry = currentPoolEntry(s);
    state.mapType = entry?.mod === 'TB' ? 'tb' : 'normal';
    state.mapMod = ['NM', 'HD', 'HR', 'DT', 'FM', 'CA'].includes(entry?.mod || '') ? entry!.mod as typeof state.mapMod : 'NM';
  }, { immediate: true });
  const rankingScores = shallowRef<RankingScoreHold | null>(null);
  // Display memory for the brief Panic reload gap. It never supplies a result,
  // and it is dropped as soon as the connection or scene changes.
  const lastScores = shallowRef<{ key: string; left: number; right: number } | null>(null);
  const scoreKey = (envelope: { session: { id: string; currentRoundId: string | null } } | null | undefined) =>
    envelope?.session ? `${envelope.session.id}:${envelope.session.currentRoundId || ''}` : '';
  const playingScores = shallowRef<ReturnType<typeof liveTeamScores>>(null);
  if (shared) watch([() => sessionClient?.snapshot.value, () => sessionClient?.connection.value, () => state.scene],
    ([envelope, connection, scene]) => {
      rankingScores.value = retainRankingScores(envelope, connection, scene, rankingScores.value);
      playingScores.value = liveTeamScores(envelope, connection);
      const scores = rankingScores.value?.scores || playingScores.value;
      if (connection === 'synced' && scene === 'playing' && scores &&
        Number.isSafeInteger(scores.left) && scores.left! >= 0 && Number.isSafeInteger(scores.right) && scores.right! >= 0) {
        lastScores.value = { key: scoreKey(envelope), left: scores.left!, right: scores.right! };
      } else if (connection !== 'synced' || scene !== 'playing') {
        lastScores.value = null;
      }
    }, { immediate: true, flush: 'sync' });
  // Panic reloads briefly report an invalid room. Keep the last complete totals
  // on screen until Playing comes back or the scene switches.
  const automaticPanicGap = computed(() => {
    const s = session.value;
    return !!s?.incident && s.incident.source === 'tosu' && s.incident.kind === 'unverified' &&
      s.incident.roundId === s.currentRoundId && sessionClient?.connection.value === 'synced';
  });
  const view = computed(() => {
    const s = session.value;
    const winnerDemo = !shared && state.scene === 'victory' ? state.winnerDemo : 'pending';
    const recapRounds = shared ? buildRecapRounds(s?.rounds ?? [], s?.pool ?? []) : buildDemoRecapRounds(winnerDemo, state.stage);
    const demoDraw = winnerDemo === 'draw';
    const base = demoDraw
      ? derive({ ...state, stage: 'exhibition' }, { type: 'fixed_maps', count: recapRounds.length, allowDraw: true })
      : derive(state, s?.match.exhibition?.series);
    const winnerTeam = shared ? s?.winner ?? null : winnerDemo === 'a' || winnerDemo === 'b' ? winnerDemo : null;
    const series = !shared && recapRounds.length
      ? { a: recapRounds.filter(item => item.winner === 'a').length, b: recapRounds.filter(item => item.winner === 'b').length }
      : { a: state.seriesA, b: state.seriesB };
    const season = s?.match.edition?.match(/^s\d+$/) ? s.match.edition.toUpperCase() : 'S11';
    const envelope = sessionClient?.snapshot.value;
    const remembered = automaticPanicGap.value && lastScores.value?.key === (s ? `${s.id}:${s.currentRoundId || ''}` : '')
      ? lastScores.value : null;
    const scores = rankingScores.value?.scores || playingScores.value ||
      (remembered ? { left: remembered.left, right: remembered.right } : null);
    const names = s ? { a: s.match.teams.a.name, b: s.match.teams.b.name } : shared ? { a: '左队待设置', b: '右队待设置' } : teamNames;
    const round = s?.rounds.find(r => r.id === s.currentRoundId);
    const recordedMap = !s?.warmup && s?.pool.find(e => e.id === round?.entryId) || null;
    const observed = observedRoomPlayers(envelope, sessionClient?.connection.value);
    const waitingRoster = (team: Team) => s?.match.teams[team].roster ?? [];
    const roster = (team: Team): RosterMember[] => shared
      ? playingRoster(team, Number.parseInt(state.mode, 10), base.count, observed, waitingRoster(team))
      : base.roster(team);
    const availableRoster = (team: Team) => displayRoster(team, waitingRoster(team), observed);
    const fullRoster = (team: Team): RosterMember[] => {
      if (!shared) return base.fullRoster(team);
      const list = availableRoster(team);
      if (list.length > 0) return list;
      const regularCount = Number.parseInt(state.mode, 10) || 4;
      return Array.from({ length: regularCount }, (_, i) => ({
        team, id: `${team}-slot-${i + 1}`, slot: i + 1,
        role: '', syntheticEx: false, placeholder: true,
        name: null, osuId: null,
      }));
    };
    const hasRoster = (team: Team) => !shared || availableRoster(team).length > 0;
    const meta = s?.match.custom ? matchFormat(s.match) : base.meta;
    const seriesTarget = s?.match.custom ? meta.target ? `${meta.format} · 先 ${meta.target}` : '先赢目标待配置' : base.seriesTarget;
    const poolName = shared
      ? (s?.match.poolId && envelope?.catalog?.pools?.find(p => p.id === s.match.poolId)?.name) || `${meta.label}图池`
      : base.poolName;
    const presentCount = (team: Team) => fullRoster(team).filter(player => player.present).length;
    const arrived = (team: Team) => presentCount(team) > 0;
    const bound = liveRoom(envelope, sessionClient?.connection.value);
    const liveMap = state.scene === 'playing' || bound ? liveBeatmap(envelope, sessionClient?.connection.value) : null;
    const currentMap = state.scene === 'playing' ? livePlayingMap(envelope, sessionClient?.connection.value, recordedMap) || recordedMap : recordedMap;
    const mapParameters = currentMap && liveMap?.id === currentMap.beatmapId ? liveMap : null;
    const formatted = (n: number | null | undefined) => formatTeamScore(n);
    const scoreA = shared ? formatted(scores?.left) : base.scoreA;
    const scoreB = shared ? formatted(scores?.right) : base.scoreB;
    const resultScores = rankingScores.value?.scores || resultTeamScores(envelope, sessionClient?.connection.value);
    const resultA = shared ? formatted(resultScores?.left) : base.resultA;
    const resultB = shared ? formatted(resultScores?.right) : base.resultB;
    const pauseTimer = shared ? s?.pauseTimer || null : null;
    const pauseRemainingMs = pauseTimer ? Math.max(0, Math.min(pauseTimer.durationSeconds * 1000, pauseTimer.endsAt - clock.value)) : 0;
    const pauseSecondsLeft = Math.ceil(pauseRemainingMs / 1000);
    const pauseClock = pauseTimer ? `${String(Math.floor(pauseSecondsLeft / 60)).padStart(2, '0')}:${String(pauseSecondsLeft % 60).padStart(2, '0')}` : '';
    const pool = shared ? (s?.pool || []).map(entry => {
      const { status, team } = poolDisplay(s!, entry.id);
      const winnerTeam = status === 'picked' || status === 'used' ? poolWinner(s!, entry.id) : null;
      const current = !!round && round.entryId === entry.id && ['prepared', 'playing'].includes(round.status);
      return { ...entry, status, actionTeam: team, winnerTeam, current,
        statusLabel: entry.mod === 'TB' && !winnerTeam && status !== 'open' ? 'TB 决胜图' : winnerTeam ? `${names[winnerTeam]} 胜利` : team && status !== 'open' ? `${names[team]} ${status === 'banned' ? '禁用' : 'Pick'}` : '', icon: status === 'banned' ? '×' : status !== 'open' ? '✓' : '' };
    }) : mapMods.map((mod, index) => {
      const status = index === 0 ? state.map : 'open';
      return { id: String(index), beatmapId: 0, mod, label: `${mod}${mapMods.slice(0, index + 1).filter(m => m === mod).length}`, title: '谱面标题占位', artist: '艺术家', difficulty: '难度', status, actionTeam: null, winnerTeam: null, current: false,
        statusLabel: status === 'open' ? '' : mapLabels[status], icon: status === 'open' ? '' : mapIcons[status] };
    });
    const banEntry = (team: Team, index: 0 | 1) => {
      if (!shared || s?.emptyBans?.[team][index]) return null;
      const ids = [...new Set([...(s?.bans[team] || []), ...pool.map(e => e.id)])]
        .filter(id => pool.some(e => e.id === id && e.status === 'banned' && e.actionTeam === team));
      return pool.find(e => e.id === ids[index]) || null;
    };
    return { ...base, meta, brand: s?.match.custom ? s.match.title : null, seriesTarget, rosterSlots: !!s?.match.custom, shared, warmup: !!s?.warmup, names, roster, fullRoster, hasRoster, poolName, players: (['a', 'b'] as const).flatMap(roster), arrived, presentCount,
      ready: (team: Team) => shared ? s?.ready[team] || false : false,
      orderLabel: (value: string) => value === 'a' || value === 'b' ? names[value] : '未确认',
      banText: (team: Team, index: 0 | 1) => {
        if (!shared) return banLabel(state.banSlots[team][index]);
        if (s?.emptyBans?.[team][index]) return '空 Ban';
        return banEntry(team, index)?.label || '未确认';
      },
      banMap: (team: Team, index: 0 | 1) => {
        if (!shared) {
          const value = state.banSlots[team][index];
          return value === 'unknown' || value === 'empty' ? null : { mod: value, number: null as string | null };
        }
        const entry = banEntry(team, index);
        if (!entry) return null;
        return { mod: entry.mod, number: entry.label.match(/(\d+)$/)?.[1] || null };
      },
      scoreA, scoreB, resultA, resultB, pool, currentMap, mapParameters, liveBeatmap: liveMap,
      pauseTimer, pauseClock, pauseTimerEnded: !!pauseTimer && pauseSecondsLeft === 0,
      pickTeam: playingPickTeam(s, currentMap),
      showPlayingScores: !shared || !!scores,
      fixedExScores: envelope?.live.tosu.data?.tourney?.competitionScore?.rule === 'ex-slots',
      parameterMode: mapParameterMode(envelope?.live.sources?.tosu === 'simulated', currentMap?.mod),
      winnerTeam, winner: winnerTeam ? names[winnerTeam] : null,
      drawnExhibition: shared ? !!s?.exhibition?.draw && s.phase === 'winner' && !s.winner : demoDraw,
      isChampionship: !base.exhibition && !s?.warmup && (shared ? isChampionshipRound(s?.match.stageName) : state.stage === 'final'),
      recapRounds, series,
      hasSeriesAdjustment: shared ? ((s?.seriesAdjustment?.a || 0) !== 0 || (s?.seriesAdjustment?.b || 0) !== 0) : false,
      roll: s?.roll || null, title: s?.match.title || 'OCLR S11',
      season,
      chat: shared ? presentMatchChat(liveRoomChat(envelope, sessionClient?.connection.value).slice(-100),
        envelope?.live.tosu.data?.tourney?.players || [], base.count * 2) : [],
      sourceStatus: shared ? envelope?.live.tosu.status || '未连接' : 'demo',
      arrivalCount: presentCount('a') + presentCount('b'),
      commentary: '高亮仅表示 tosu 当前捕获到该 UID，不代表下一图上场名单。',
      exLabel: shared && s?.ex.team ? (s.ex.team === 'a' ? 'EX · 红队' : 'EX · 蓝队') : base.exLabel,
      exTitle: shared && s?.ex.team ? `EX · ${names[s.ex.team]}开启` : base.exTitle,
      roomIpc: bound?.ipcState ?? null,
      connection: sessionClient?.connection.value || 'demo'
    };
  });
  const feedback = ref('Ban 槽默认未确认。');
  const update = (field: Field, value: string) => Object.assign(state, changeField(state, field, value));
  const select = (field: Field, event: Event) => update(field, (event.target as HTMLSelectElement).value);
  const ban = (team: Team, index: 0 | 1, event: Event) => {
    const select = event.target as HTMLSelectElement;
    const result = changeBan(state, team, index, select.value);
    Object.assign(state, result.state);
    select.value = state.banSlots[team][index];
    feedback.value = result.feedback;
  };
  const cycleMap = () => {
    const order = ['banned', 'picked', 'open'] as const;
    update('map', order[(order.indexOf(state.map) + 1) % order.length]!);
  };
  const toggleClean = () => {
    update('clean', state.clean ? '0' : '1');
    if (state.clean && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };
  const onKeydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(target.tagName))) return;
    if (/^[1-6]$/.test(event.key)) {
      event.preventDefault(); update('scene', scenes[Number(event.key) - 1]!);
    } else if (event.key.toLowerCase() === 'c' || (event.key === 'Escape' && state.clean)) {
      event.preventDefault(); toggleClean();
    }
  };
  const onLocation = () => Object.assign(state, parseLocation(location.search, location.hash));
  const stopWatch = watch(state, () => {
    if (shared) { document.body.classList.add('is-clean', 'is-shared-output'); document.title = session.value?.match.custom ? `${session.value.match.title} · 共享输出` : 'OCLR · 共享直播输出'; return; }
    const url = new URL(location.href);
    for (const key of [...Object.values(urlKeys), 'banA1', 'banA2', 'banB1', 'banB2']) url.searchParams.delete(key);
    url.hash = serializeState(state);
    try { history.replaceState(null, '', url); } catch { /* OBS can restrict history; rendering still works. */ }
    document.body.classList.toggle('is-clean', state.clean);
    Object.assign(document.body.dataset, {
      scene: state.scene, clean: String(state.clean), mode: state.mode,
      activeMode: `${view.value.count}v${view.value.count}`, lead: state.lead
    });
    document.title = state.clean ? '干净输出 · Esc 退出 · OCLR S11 Neon Broadcast' : 'OCLR S11 直播 UI · Neon Broadcast 视觉评审';
  }, { immediate: true, flush: 'sync' });
  onMounted(() => {
    if (shared) return;
    window.addEventListener('keydown', onKeydown);
    window.addEventListener('hashchange', onLocation);
    window.addEventListener('popstate', onLocation);
  });
  onUnmounted(() => {
    stopWatch();
    window.removeEventListener('keydown', onKeydown);
    window.removeEventListener('hashchange', onLocation);
    window.removeEventListener('popstate', onLocation);
    document.body.classList.remove('is-clean', 'is-shared-output');
    for (const key of ['scene', 'clean', 'mode', 'activeMode', 'lead']) delete document.body.dataset[key];
  });
  const prism = usePrismSceneTransition({
    targetScene: computed(() => state.scene),
    motionReady,
    motionScope,
    calloutSource: computed(() => ({
      shared,
      warmup: view.value.warmup,
      ex: view.value.ex,
      exTeam: state.exTeam,
      exLabel: view.value.exLabel,
      mod: view.value.mod,
      mapType: state.mapType,
      mapMod: state.mapMod,
      names: view.value.names,
      pickTeam: view.value.pickTeam,
      currentMap: view.value.currentMap,
      mapParameters: view.value.mapParameters,
      parameterMode: view.value.parameterMode,
    })),
  });
  const displayedScene = prism.displayedScene;
  const receivedScore = (value: string) => /^\d[\d']*$/.test(value);
  const roomTotals = computed(() => (displayedScene.value === 'playing' || view.value.warmup) &&
    (view.value.fixedExScores && view.value.showPlayingScores || receivedScore(view.value.scoreA) && receivedScore(view.value.scoreB)));
  // Header totals and the difference share a lifecycle: only fresh Playing
  // updates interpolate; joining, Ranking and a new run establish exact baselines.
  const scoreMotion = computed(() => roomTotals.value && motionReady.value &&
    (!view.value.shared || view.value.connection === 'synced' && view.value.roomIpc === 3));
  const scoreScope = computed(() => JSON.stringify([motionScope.value, session.value?.currentRoundId,
    session.value?.rounds.find(r => r.id === session.value?.currentRoundId)?.runId,
    view.value.currentMap?.beatmapId, view.value.warmup]));
  return { state, displayedScene, prism, view, motionScope, motionReady, roomTotals, scoreMotion, scoreScope, session, feedback, update, select, ban, toggleClean, cycleMap, mapLabels };
}
export type OverlayController = ReturnType<typeof createOverlay>;
export const overlayKey: InjectionKey<OverlayController> = Symbol('overlay');
export function useOverlay() {
  const controller = inject(overlayKey);
  if (!controller) throw new Error('OVERLAY_PROVIDER_REQUIRED');
  return controller;
}

export function useCanvasFit() {
  const stage = ref<HTMLElement | null>(null);
  const scale = ref(1);
  let frame = 0;
  let observer: ResizeObserver | undefined;
  let disposed = false;
  const fit = () => {
    const element = stage.value;
    if (!element) return;
    const style = getComputedStyle(element);
    const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    scale.value = Math.max(0.001, Math.min(width / 1920, height / 1080));
  };
  const schedule = () => {
    if (disposed) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fit);
  };
  onMounted(async () => {
    await nextTick();
    if (disposed) return;
    fit();
    observer = new ResizeObserver(schedule);
    if (stage.value) observer.observe(stage.value);
    window.addEventListener('resize', schedule);
    void document.fonts.ready.then(schedule);
  });
  onUnmounted(() => { disposed = true; observer?.disconnect(); cancelAnimationFrame(frame); window.removeEventListener('resize', schedule); });
  return { stage, scale };
}
