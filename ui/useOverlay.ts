import { computed, inject, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, watch, type InjectionKey } from 'vue';
import { banLabel, changeBan, changeField, derive, mapIcons, mapLabels, mapMods, normalizeScene, parseLocation, scenes, serializeState, teamNames, urlKeys, type Field, type RosterMember, type Scene, type Team } from './model';
import { useSession } from './session';
import { useMotionReady } from './motion';
import { displaySlotLabel, poolDisplay, poolWinner } from './poolDisplay';
import { liveBeatmap, livePlayingMap, liveRoom, liveRoomChat, liveTeamScores, playingPickTeam, resultTeamScores, shouldShowRoomTotals } from './liveScores';
import { retainRankingScores, type RankingScoreHold } from './rankingScoreHold';
import { matchFormat } from './matchFormat';
import { formatTeamScore } from './scoreFormat';
import { presentMatchChat } from './matchChat';
import { syncPoolMetadata } from './mapMetadata';
import { mapParameterMode } from './mapParameters';
import { buildDemoRecapRounds, buildRecapRounds, isChampionshipRound } from './victoryDisplay';
import { currentPoolEntry } from '../src/playing-layout.js';
import { displayRoster, observedRoomPlayers, playingRoster } from './rosterDisplay';
import { usePrismSceneTransition } from './usePrismTransition';
import { advanceRoomChatCursor, buildDefaultPickTimer, createRoomChatCursor, evaluateRoomTimer, parseRoomTimerCommand, pickTimerKey, type RoomTimerState } from './bpTimer';

export function createOverlay(shared = false) {
  const state = reactive(parseLocation(shared ? '' : location.search, shared ? '' : location.hash));
  const sessionClient = shared ? useSession() : null;
  if (sessionClient) watch(() => JSON.stringify(sessionClient.snapshot.value?.live.beatmaps?.files), (_, __, cleanup) => {
    cleanup(syncPoolMetadata(sessionClient.snapshot.value?.live.beatmaps?.files ?? {}));
  }, { immediate: true });
  const session = computed(() => sessionClient?.snapshot.value?.session || null);
  const liveBeatmapId = computed(() => {
    const map = liveBeatmap(sessionClient?.snapshot.value, sessionClient?.connection.value);
    return map ? map.id : null;
  });
  // The pause & BP countdowns tick locally only while active, keeping idle output cheap.
  const clock = ref(Date.now());
  const roomTimer = shallowRef<RoomTimerState | null>(null);
  let roomTimerSource: 'room' | 'pick' | null = null;
  let handledPickKey: string | null = null;
  let chatCursor = createRoomChatCursor();
  let lastSessionId: string | null = null;
  let pauseClockTimer: ReturnType<typeof setInterval> | undefined;
  if (shared) pauseClockTimer = setInterval(() => {
    const hasPause = session.value?.scene === 'pause' && (session.value?.pauseTimer || session.value?.resumeAt);
    const hasBpTimer = roomTimer.value !== null;
    if (!hasPause && !hasBpTimer) return;
    const now = Date.now();
    clock.value = now;
    if (roomTimer.value && !evaluateRoomTimer(roomTimer.value, now)) {
      roomTimer.value = null;
      roomTimerSource = null;
    }
  }, 200);
  watch(() => [session.value?.pauseTimer, session.value?.resumeAt], () => { clock.value = Date.now(); });
  if (shared) watch(
    [() => sessionClient?.snapshot.value, () => sessionClient?.connection.value, () => session.value?.id],
    ([envelope, connection, sid]) => {
      if (sid !== lastSessionId) {
        lastSessionId = sid ?? null;
        chatCursor = createRoomChatCursor();
        roomTimer.value = null;
        roomTimerSource = null;
        handledPickKey = null;
      }
      if (!envelope || connection !== 'synced') {
        chatCursor = createRoomChatCursor();
        roomTimer.value = null;
        roomTimerSource = null;
        handledPickKey = null;
        return;
      }
      const now = Date.now();
      const ipc = liveRoom(envelope, connection)?.ipcState ?? null;
      const activePick = session.value?.warmup ? null : (session.value?.activePick ?? null);
      const pickKey = pickTimerKey(activePick);

      if (ipc === 3) {
        roomTimer.value = null;
        roomTimerSource = null;
        if (pickKey) handledPickKey = pickKey;
      } else if (activePick?.started || ipc === 4) {
        if (roomTimerSource === 'pick') {
          roomTimer.value = null;
          roomTimerSource = null;
        }
        if (pickKey && activePick?.started) handledPickKey = pickKey;
      } else if (!pickKey) {
        if (roomTimerSource === 'pick') {
          roomTimer.value = null;
          roomTimerSource = null;
        }
        handledPickKey = null;
      }

      const rawChat = liveRoomChat(envelope, connection);
      const newLines = advanceRoomChatCursor(chatCursor, rawChat);
      let roomCommandHandled = false;
      for (const line of newLines) {
        const cmd = parseRoomTimerCommand(line);
        if (!cmd) continue;
        roomCommandHandled = true;
        if (cmd.kind === 'clear') {
          roomTimer.value = null;
          roomTimerSource = null;
          if (pickKey) handledPickKey = pickKey;
        } else if (cmd.kind === 'start' && ipc !== 3) {
          roomTimer.value = {
            durationSeconds: cmd.durationSeconds,
            startedAt: now,
            endsAt: now + cmd.durationSeconds * 1000,
          };
          roomTimerSource = 'room';
          clock.value = now;
          if (pickKey) handledPickKey = pickKey;
        }
      }

      if (!roomCommandHandled && pickKey && pickKey !== handledPickKey && !activePick?.started && ipc !== 3 && ipc !== 4) {
        handledPickKey = pickKey;
        const freshRoomTimer = roomTimerSource === 'room' && roomTimer.value && (now - roomTimer.value.startedAt) <= 8000;
        if (!freshRoomTimer) {
          const fallback = buildDefaultPickTimer(activePick, now);
          if (fallback) {
            roomTimer.value = fallback;
            roomTimerSource = 'pick';
            clock.value = now;
          }
        }
      }
    },
    { immediate: true },
  );
  onUnmounted(() => clearInterval(pauseClockTimer));
  const motionScope = computed(() => shared ? `${session.value?.id}:${sessionClient?.presentationEpoch.value}:${sessionClient?.connection.value}` : 'demo');
  const motionReady = useMotionReady(motionScope);
  if (shared) watch([session, liveBeatmapId], ([s, mapId]) => {
    state.clean = true;
    state.seriesA = s?.series.a ?? null;
    state.seriesB = s?.series.b ?? null;
    if (!s) return;
    state.scene = normalizeScene(s.scene);
    state.mode = s.match.mode;
    state.source = s.match.source;
    state.stage = s.match.stage;
    state.pickFirst = s.roll.pickFirst || 'unknown';
    state.banFirst = s.match.stage === 'exhibition' ? 'unknown' : s.roll.banFirst || 'unknown';
    state.pauseType = s.pauseType;
    const exEnabled = s.match.custom
      ? !s.match.ldcS2?.enabled && s.match.exEnabled === true && Number.parseInt(s.match.mode, 10) >= 2
      : s.match.stage !== 'exhibition';
    state.exTeam = exEnabled && s.ex.team ? s.ex.team : 'none';
    state.exA = s.ex.remaining.a;
    state.exB = s.ex.remaining.b;
    const entry = currentPoolEntry(s, mapId);
    state.mapType = entry?.mod === 'TB' ? 'tb' : 'normal';
    state.mapMod = ['NM', 'HD', 'HR', 'DT', 'FM', 'CA'].includes(entry?.mod || '') ? entry!.mod as typeof state.mapMod : 'NM';
  }, { immediate: true });
  const rankingScores = shallowRef<RankingScoreHold | null>(null);
  const playingScores = shallowRef<ReturnType<typeof liveTeamScores>>(null);
  if (shared) watch([() => sessionClient?.snapshot.value, () => sessionClient?.connection.value, () => state.scene],
    ([envelope, connection, scene]) => {
      rankingScores.value = retainRankingScores(envelope, connection, scene, rankingScores.value);
      playingScores.value = liveTeamScores(envelope, connection);
    }, { immediate: true, flush: 'sync' });
  const view = computed(() => {
    const s = session.value;
    const winnerDemo = !shared && state.scene === 'victory' ? state.winnerDemo : 'pending';
    const recapRounds = shared ? buildRecapRounds(s?.mapResults ?? [], s?.pool ?? []) : buildDemoRecapRounds(winnerDemo, state.stage);
    const demoDraw = winnerDemo === 'draw';
    const base = demoDraw
      ? derive({ ...state, stage: 'exhibition' }, { type: 'fixed_maps', count: recapRounds.length, allowDraw: true })
      : derive(state, s?.match.exhibition?.series);
    const winnerTeam = shared
      ? (s?.winnerConfirmed ? s.winner : null)
      : winnerDemo === 'a' || winnerDemo === 'b' ? winnerDemo : null;
    const series = !shared && recapRounds.length
      ? { a: recapRounds.filter(item => item.winner === 'a').length, b: recapRounds.filter(item => item.winner === 'b').length }
      : { a: state.seriesA, b: state.seriesB };
    const season = s?.match.edition?.match(/^s\d+$/) ? s.match.edition.toUpperCase() : 'S11';
    const envelope = sessionClient?.snapshot.value;
    const scores = rankingScores.value?.scores || playingScores.value;
    const names = s ? { a: s.match.teams.a.name, b: s.match.teams.b.name } : shared ? { a: '左队待设置', b: '右队待设置' } : teamNames;
    const activeEntry = !s?.warmup && s?.activePick ? s.pool.find(e => e.id === s.activePick!.entryId) || null : null;
    const lastResultEntryId = !s?.warmup && !activeEntry ? s?.mapResults.at(-1)?.entryId ?? null : null;
    const lastResultEntry = lastResultEntryId ? s?.pool.find(e => e.id === lastResultEntryId) || null : null;
    const recordedMap = activeEntry ?? lastResultEntry;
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
    const seriesTarget = s?.match.custom ? (meta.target ? `${meta.format} · 先 ${meta.target}` : '先赢目标待配置') : base.seriesTarget;
    const poolName = shared
      ? (s?.match.poolId && envelope?.catalog?.pools?.find(p => p.id === s.match.poolId)?.name) || `${meta.label}图池`
      : base.poolName;
    const presentCount = (team: Team) => fullRoster(team).filter(player => player.present).length;
    const arrived = (team: Team) => presentCount(team) > 0;
    const bound = liveRoom(envelope, sessionClient?.connection.value);
    const liveMap = state.scene === 'playing' || bound ? liveBeatmap(envelope, sessionClient?.connection.value) : null;
    const currentMap = state.scene === 'playing'
      ? livePlayingMap(envelope, sessionClient?.connection.value, recordedMap) || recordedMap
      : recordedMap;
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
    const pauseProgress = pauseTimer && pauseTimer.durationSeconds > 0
      ? Number((pauseRemainingMs / (pauseTimer.durationSeconds * 1000)).toFixed(4))
      : 0;
    const pauseTeam = shared && s?.pauseType === 'tactical' ? s.pauseTeam : null;
    const pauseTeamName = pauseTeam ? names[pauseTeam] : null;
    const pool = shared ? (s?.pool || []).map(entry => {
      const { status, team } = poolDisplay(s!, entry.id);
      const winnerTeam = status === 'picked' || status === 'used' ? poolWinner(s!, entry.id) : null;
      const current = s?.activePick?.entryId === entry.id;
      return {
        ...entry, status, actionTeam: team, winnerTeam, current,
        statusLabel: entry.mod === 'TB' && !winnerTeam && status !== 'open'
          ? 'TB 决胜图'
          : winnerTeam
            ? (entry.mod !== 'TB' && team
              ? `${names[team]} Pick · ${names[winnerTeam]} 胜利`
              : `${names[winnerTeam]} 胜利`)
            : team && status !== 'open'
              ? `${names[team]} ${status === 'banned' ? '禁用' : 'Pick'}`
              : '',
        icon: status === 'banned' ? '×' : status !== 'open' ? '✓' : '',
      };
    }) : mapMods.map((mod, index) => {
      const status = index === 0 ? state.map : 'open';
      return {
        id: String(index), beatmapId: 0, mod, label: `${mod}${mapMods.slice(0, index + 1).filter(m => m === mod).length}`,
        title: '谱面标题占位', artist: '艺术家', difficulty: '难度', status, actionTeam: null, winnerTeam: null, current: false,
        statusLabel: status === 'open' ? '' : mapLabels[status], icon: status === 'open' ? '' : mapIcons[status],
      };
    });
    const banEntry = (team: Team, index: number) => {
      if (!shared || s?.emptyBans?.[team]?.[index]) return null;
      const id = s?.bans?.[team]?.[index];
      return id ? pool.find(e => e.id === id) || null : null;
    };
    const isCustom = Boolean(s?.match.custom);
    const ldcConfig = shared && isCustom ? s?.match.ldcS2 : null;
    const currentScore = bound && (bound.ipcState === 3 || bound.ipcState === 4) ? bound.competitionScore : null;
    const liveLdcCalc = currentScore?.rule === 'ldc-s2-v3.1' ? currentScore : null;
    const ldcActive = currentScore ? Boolean(liveLdcCalc) : Boolean(ldcConfig?.enabled);
    const ldcCalculation = ldcActive ? (liveLdcCalc ?? rankingScores.value?.ldcCalculation ?? null) : null;
    const rawMask = ldcConfig?.mask;
    const ldcMask = {
      align: rawMask?.align === 'top-right' ? ('top-right' as const) : ('top-center' as const),
      width: rawMask?.width ?? 188,
      height: rawMask?.height ?? 44,
      offsetX: rawMask?.offsetX ?? 0,
      offsetY: rawMask?.offsetY ?? 0,
      opacity: typeof rawMask?.opacity === 'number' && Number.isFinite(rawMask.opacity) ? rawMask.opacity : 100,
    };
    const exEnabled = shared
      ? (isCustom ? !ldcActive && s?.match.exEnabled === true && Number.parseInt(state.mode, 10) >= 2 : s?.match.stage !== 'exhibition')
      : !base.exhibition;
    const banCount = shared
      ? (s?.bans?.a?.length ?? (isCustom ? (s?.match.banCount ?? 2) : 2))
      : 2;
    const logoMode = isCustom
      ? (s?.match.logoMode || (s?.match.logoUpdatedAt ? 'image' : 'text'))
      : 'image';
    const logoUrl = isCustom && s?.match.logoUpdatedAt
      ? `/api/custom-logo?v=${encodeURIComponent(s.match.logoUpdatedAt)}`
      : null;
    const flags: Record<Team, string | null> = {
      a: isCustom && s?.match.teams.a?.flagUpdatedAt
        ? `/api/custom-flag/a?v=${encodeURIComponent(s.match.teams.a.flagUpdatedAt)}`
        : null,
      b: isCustom && s?.match.teams.b?.flagUpdatedAt
        ? `/api/custom-flag/b?v=${encodeURIComponent(s.match.teams.b.flagUpdatedAt)}`
        : null,
    };
    const accentColor = isCustom && s?.match.accentColor && /^#[0-9a-fA-F]{6}$/.test(s.match.accentColor)
      ? s.match.accentColor
      : '#d9483b';
    const showStreamChat = isCustom ? s?.match.showStreamChat === true : true;
    const showVictoryRecap = isCustom ? s?.match.showVictoryRecap === true : false;
    const victoryBans = (team: Team): Array<{ key: string; mod: string; label: string; empty?: boolean }> => {
      if (base.exhibition) return [];
      const items: Array<{ key: string; mod: string; label: string; empty?: boolean }> = [];
      if (!shared) {
        for (let idx = 0; idx < 2; idx++) {
          const slot = state.banSlots[team][idx as 0 | 1];
          if (slot === 'empty') items.push({ key: `${team}-${idx}`, mod: 'EMPTY', label: 'NO BAN', empty: true });
          else if (slot !== 'unknown') items.push({ key: `${team}-${idx}`, mod: slot, label: slot });
        }
        return items;
      }
      for (let idx = 0; idx < banCount; idx++) {
        if (s?.emptyBans?.[team]?.[idx]) {
          items.push({ key: `${team}-${idx}`, mod: 'EMPTY', label: 'NO BAN', empty: true });
        } else {
          const entry = banEntry(team, idx);
          if (entry) {
            items.push({
              key: `${team}-${idx}`,
              mod: entry.mod,
              label: displaySlotLabel(entry, pool) || entry.mod,
            });
          }
        }
      }
      return items;
    };
    const hasVictoryBpSummary = !base.exhibition && !s?.warmup && (
      state.pickFirst === 'a' || state.pickFirst === 'b' ||
      state.banFirst === 'a' || state.banFirst === 'b' ||
      victoryBans('a').length > 0 || victoryBans('b').length > 0
    );
    const recordedWinsA = s ? s.mapResults.filter(r => r.winner === 'a').length : 0;
    const recordedWinsB = s ? s.mapResults.filter(r => r.winner === 'b').length : 0;
    const roundNumber = shared
      ? Math.max(1, (s?.mapResults.length ?? 0) + (s?.activePick ? 1 : 0))
      : Math.max(1, (series.a ?? 0) + (series.b ?? 0) + 1);
    const openMapsCount = pool.filter(entry => entry.mod !== 'TB' && entry.status === 'open').length;
    const tbEntry = pool.find(entry => entry.mod === 'TB') || null;
    const bpCurrent = s?.bpCursor?.current || null;
    const matchPointTeam = meta.target && series.a !== null && series.b !== null
      ? (series.a === meta.target - 1 && series.b === meta.target - 1
        ? 'tb'
        : series.a === meta.target - 1
          ? 'a'
          : series.b === meta.target - 1
            ? 'b'
            : null)
      : null;
    const returnNextPhase = (() => {
      if (s?.warmup) return '';
      if (matchPointTeam === 'tb') return 'TIEBREAKER';
      if (bpCurrent) {
        const teamLabel = bpCurrent.team === 'a' ? names.a : names.b;
        return bpCurrent.kind === 'ban' ? `BAN · ${teamLabel}` : `PICK · ${teamLabel}`;
      }
      if (matchPointTeam === 'a' || matchPointTeam === 'b') {
        return `MATCH POINT · ${names[matchPointTeam]}`;
      }
      return '';
    })();
    return {
      ...base,
      ex: exEnabled && base.ex,
      exEnabled,
      isCustom,
      banCount,
      logoMode,
      logoUrl,
      flags,
      accentColor,
      showStreamChat,
      showVictoryRecap,
      victoryBans,
      hasVictoryBpSummary,
      roundNumber,
      openMapsCount,
      returnNextPhase,
      bpCurrent,
      matchPointTeam,
      fmEzMultiplier: isCustom ? (s?.match.fmEzMultiplier ?? 1) : 1,
      meta,
      brand: isCustom ? s!.match.title : null,
      seriesTarget,
      rosterSlots: isCustom,
      shared,
      warmup: !!s?.warmup,
      names,
      roster,
      fullRoster,
      hasRoster,
      poolName,
      players: (['a', 'b'] as const).flatMap(roster),
      arrived,
      presentCount,
      ready: (team: Team) => shared ? s?.ready[team] || false : false,
      orderLabel: (value: string) => value === 'a' || value === 'b' ? names[value] : '未确认',
      banText: (team: Team, index: number) => {
        if (!shared) return banLabel(state.banSlots[team][index as 0 | 1]);
        if (s?.emptyBans?.[team]?.[index]) return '空 Ban';
        return banEntry(team, index)?.label || '未确认';
      },
      banMap: (team: Team, index: number) => {
        if (!shared) {
          const value = state.banSlots[team][index as 0 | 1];
          return value === 'unknown' || value === 'empty' ? null : { mod: value, number: null as string | null };
        }
        const entry = banEntry(team, index);
        if (!entry) return null;
        return { mod: entry.mod, number: entry.label.match(/(\d+)$/)?.[1] || null };
      },
      scoreA, scoreB, resultA, resultB, pool, currentMap, mapParameters, liveBeatmap: liveMap,
      bpTimer: shared ? evaluateRoomTimer(roomTimer.value, clock.value) : null,
      pauseTimer, pauseClock, pauseProgress, pauseTimerEnded: !!pauseTimer && pauseSecondsLeft === 0,
      pauseTeam,
      pauseTeamName,
      pauseTypeLabel: pauseTeamName ? `战术暂停 · ${pauseTeamName}` : base.pauseTypeLabel,
      pauseA: shared ? (pauseTeam === 'a' ? '本次使用中' : '—') : base.pauseA,
      pauseB: shared ? (pauseTeam === 'b' ? '本次使用中' : '—') : base.pauseB,
      pickTeam: shared
        ? playingPickTeam(s, currentMap)
        : (state.mapType === 'tb' ? null : (state.lead.startsWith('right') ? 'b' : 'a')),
      pickTeamName: (() => {
        const team = shared
          ? playingPickTeam(s, currentMap)
          : (state.mapType === 'tb' ? null : (state.lead.startsWith('right') ? 'b' : 'a'));
        return team === 'a' || team === 'b' ? names[team] : null;
      })(),
      showPlayingScores: !shared || !!scores || Boolean(ldcCalculation),
      fixedExScores: envelope?.live.tosu.data?.tourney?.competitionScore?.rule === 'ex-slots' || Boolean(ldcCalculation),
      ldcActive,
      ldcCalculation,
      ldcMask,
      ldcEstimated: Boolean(ldcActive && (ldcCalculation?.estimated ?? ldcConfig?.dataset?.precisionMode !== 'official-exact')),
      ldcPendingTotal: Boolean(ldcCalculation && (ldcCalculation.totalScore.left === null || ldcCalculation.totalScore.right === null)),
      parameterMode: mapParameterMode(envelope?.live.sources?.tosu === 'simulated', currentMap?.mod),
      winnerTeam,
      winner: winnerTeam ? names[winnerTeam] : null,
      winnerForced: shared ? Boolean(s?.winnerConfirmed && s.winnerForced) : false,
      drawnExhibition: shared ? Boolean(s?.winnerConfirmed && s.winner === null && s.exhibition?.draw) : demoDraw,
      isChampionship: !base.exhibition && !s?.warmup && (shared ? isChampionshipRound(s?.match.stageName) : state.stage === 'final'),
      recapRounds,
      series,
      hasSeriesAdjustment: shared && s ? (s.series.a !== recordedWinsA || s.series.b !== recordedWinsB) : false,
      roll: s?.roll || null,
      title: s?.match.title || 'OCLR S11',
      season,
      chat: shared ? presentMatchChat(liveRoomChat(envelope, sessionClient?.connection.value).slice(-100),
        envelope?.live.tosu.data?.tourney?.players || [], base.count * 2) : [],
      sourceStatus: shared ? envelope?.live.tosu.status || '未连接' : 'demo',
      arrivalCount: presentCount('a') + presentCount('b'),
      commentary: '高亮仅表示 tosu 当前捕获到该 UID，不代表下一图上场名单。',
      exLabel: shared && s?.ex.team ? (s.ex.team === 'a' ? 'EX · 红队' : 'EX · 蓝队') : base.exLabel,
      exTitle: shared && s?.ex.team ? `EX · ${names[s.ex.team]}开启` : base.exTitle,
      roomIpc: bound?.ipcState ?? null,
      connection: sessionClient?.connection.value || 'demo',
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
    if (shared) {
      document.body.classList.add('is-clean', 'is-shared-output');
      document.title = session.value?.match.custom ? `${session.value.match.title} · 共享输出` : 'OCLR · 共享直播输出';
      return;
    }
    const url = new URL(location.href);
    for (const key of [...Object.values(urlKeys), 'banA1', 'banA2', 'banB1', 'banB2']) url.searchParams.delete(key);
    url.hash = serializeState(state);
    try { history.replaceState(null, '', url); } catch { /* OBS can restrict history; rendering still works. */ }
    document.body.classList.toggle('is-clean', state.clean);
    Object.assign(document.body.dataset, {
      scene: state.scene, clean: String(state.clean), mode: state.mode,
      activeMode: `${view.value.count}v${view.value.count}`, lead: state.lead,
    });
    document.title = state.clean ? '干净输出 · Esc 退出 · Paper & Ink 播出界面' : 'osu! 赛事直播 UI · Paper & Ink 视觉评审';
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
      pool: view.value.pool,
      mapParameters: view.value.mapParameters,
      parameterMode: view.value.parameterMode,
    })),
  });
  const displayedScene = prism.displayedScene;
  const roomTotals = computed(() => shouldShowRoomTotals(
    displayedScene.value,
    view.value.fixedExScores,
    view.value.showPlayingScores,
    view.value.scoreA,
    view.value.scoreB,
  ));
  // Header totals and the difference share a lifecycle: only fresh Playing
  // updates interpolate; joining, Ranking and a new run establish exact baselines.
  const scoreMotion = computed(() => roomTotals.value && motionReady.value &&
    (!view.value.shared || view.value.connection === 'synced' && view.value.roomIpc === 3));
  const scoreScope = computed(() => JSON.stringify([
    motionScope.value,
    session.value?.activePick?.entryId ?? null,
    session.value?.activePick?.at ?? null,
    session.value?.mapResults.length ?? 0,
    view.value.currentMap?.beatmapId ?? null,
    view.value.warmup,
  ]));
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
