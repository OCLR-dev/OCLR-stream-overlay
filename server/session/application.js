import { randomUUID } from 'node:crypto';
import { migrateToV3, validateSessionV3 } from './records.js';
import {
  observedTransition,
  observation,
  newSession,
  requireValue,
  SessionRejection,
  transition,
} from './model.js';
import { RoomAutomation } from './automation.js';
import { observeExScores, poolEntryForFrame } from './ex-scoring.js';
import { observeFmPlayingMods } from './scoring.js';
import { PickSceneDelay } from './pick-scene-delay.js';
import { MatchChatHistory } from './chat-history.js';

function forkObserver(observer) {
  const next = new observer.constructor();
  next.restoreEvidence(observer.checkpoint());
  return next;
}

function sameBpAction(a, b) {
  return a === b || (Boolean(a && b) &&
    a.kind === b.kind && a.team === b.team &&
    (a.slot ?? null) === (b.slot ?? null) &&
    (a.ordinal ?? null) === (b.ordinal ?? null));
}

export class SessionApplication {
  constructor({ state = newSession() } = {}) {
    if (state.schema === 3) validateSessionV3(state);
    this.state = validateSessionV3(migrateToV3(state));
    this.automation = new RoomAutomation();
    this.closed = false;
    this.resumeTimer = null;
    this.exScoreEvidence = null;
    this.fmPlayingMods = null;
    this.receivedAt = 0;
    this.roomMap = { id: null, at: 0 };
    this.chatHistory = new MatchChatHistory(this.state.id);
    this.live = {
      chat: this.chatHistory.value,
      tosu: { status: 'idle', updatedAt: null, data: null },
      oclr: { status: 'idle', updatedAt: null, error: null },
      note: '等待房间资料，自动化意图保持开启',
    };
    this.pickScene = new PickSceneDelay(token => this.enqueue(async () => {
      if (!this.pickScene.matches(token, this.state)) return;
      const next = observedTransition(
        this.state,
        observation(this.state, 'scene', { scene: 'playing' }),
        '本次 Pick 展示满 7.5 秒：自动切到 Playing（本局仍等待比赛开始）',
        randomUUID(),
        { undo: false },
      );
      await this.save(next);
      this.emit();
    }).catch(() => {
      this.pickScene.retry(token, this.state);
      this.live.note = '自动切换画面未保存，请检查本机存储';
      this.emit();
    }));
    this.scheduleResume();
  }

  close() {
    this.closed = true;
    this.pickScene.cancel();
    clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
  }

  // "即将开始" gives a 10 second grace period. The deadline lives in the
  // session, so a reload keeps counting and the output does not depend on the
  // console staying open.
  scheduleResume(retryMs = 0) {
    clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    if (this.closed || !this.state.paused || !Number.isSafeInteger(this.state.resumeAt)) return;
    const token = { matchId: this.state.id, deadline: this.state.resumeAt };
    const delay = Math.max(retryMs, token.deadline - Date.now());
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      this.resumeNow(token);
    }, delay);
    this.resumeTimer.unref?.();
  }

  resumeNow(token = { matchId: this.state.id, deadline: this.state.resumeAt }) {
    return this.enqueue(async () => {
      if (this.closed || this.state.id !== token.matchId || this.state.resumeAt !== token.deadline) return;
      if (!this.state.paused || !this.state.returnScene || !Number.isSafeInteger(this.state.resumeAt)) return;
      if (this.state.resumeAt > Date.now()) {
        this.scheduleResume();
        return;
      }
      const next = observedTransition(
        this.state,
        observation(this.state, 'resume-deadline', { deadline: this.state.resumeAt, now: Date.now() }),
        '“即将开始”倒计时结束：已自动返回暂停前的画面',
        randomUUID(),
        { undo: false },
      );
      await this.save(next);
      this.live.note = '“即将开始”倒计时结束，已自动返回暂停前的画面';
      this.emit();
    }).catch(() => {
      if (this.state.id === token.matchId && this.state.resumeAt === token.deadline) this.scheduleResume(1000);
      this.live.note = '“即将开始”自动返回未保存，请检查本机存储';
      this.emit();
    });
  }

  command(command) {
    return this.enqueue(async () => {
      const startupToken = command.payload?.startupChoice;
      if (command.type === 'continue-match' || startupToken !== undefined) {
        requireValue(
          startupToken && startupToken === this.startupChoice &&
          ['continue-match', 'next-match'].includes(command.type),
          '开场选择已更新，请核对当前比赛',
        );
        if (command.type === 'continue-match') {
          this.startupChoice = null;
          this.emit();
          return this.snapshot();
        }
      }

      if (!this.state.commandIds.includes(command.id) && command.type === 'set-ex' &&
          ['a', 'b'].includes(command.payload?.team)) {
        const freshLive = this.live.tosu.status === 'live' && Date.now() - this.receivedAt < 5000;
        requireValue(!this.automation.activeRun?.ldcLock || this.live.tosu.data?.tourney?.ipcState !== 3, '本图使用 LDC 计分，不能启用 EX');
        if (freshLive && poolEntryForFrame(this.state, this.live.tosu.data, this.automation.activeRun?.entryId ?? null)?.mod === 'TB') {
          throw new SessionRejection('TB 禁 EX');
        }
      }

      const run = this.automation.activeRun;
      if (command.type === 'ldc-referee-score') {
        const room = this.live.tosu.data?.tourney;
        const p = command.payload;
        requireValue(this.live.tosu.status === 'live' && Date.now() - this.receivedAt < 5000 &&
          run?.ldcLock && run.id === p?.runId && room?.ipcState === 4 && run.mapId === this.live.tosu.data.beatmap?.id &&
          !run.awardedResultId && !run.retracted, '本局结算已变化，请刷新后核对');
        const player = this.snapshot().live.tosu.data.tourney.competitionScore.players.find(item => item.osuId === p.osuId);
        requireValue(player && (p.score === null ? player.refereeConfirmed : player.canCorrect && !player.refereeConfirmed) &&
          player.rawScore === p.clientScore && player.mods === p.mods && player.side === p.side,
          '选手成绩或 Mod 已变化，请重新核对');
        requireValue(p.score === null || (Number.isSafeInteger(p.score) && p.score >= 0), '原分须为非负整数');
        const entries = run.ldcLock.refereeScores ??= {};
        if (p.score === null) delete entries[p.osuId];
        else entries[p.osuId] = { clientScore: p.clientScore, side: p.side, mods: p.mods, score: p.score };
        this.emit();
        return this.snapshot();
      }

      const before = this.state;
      const next = transition(before, command);
      if (command.type === 'set-ldc-s2' && next.match.ldcS2?.enabled && !before.match.ldcS2?.enabled && run && before.ex.team) {
        throw new SessionRejection('本局已启用 EX，请返回房间后再切换 LDC');
      }

      if (next !== before) {
        const switchedMatch = command.type === 'next-match' || (command.type === 'import-streaming' && next.id !== before.id);
        if (switchedMatch) await this.archive();

        const allowPickScene = !['undo', 'replay-last-map', 'resume'].includes(command.type);
        await this.save(next, { allowPickScene });
        if (switchedMatch) this.startupChoice = null;

        if (['display', 'undo', 'replay-last-map'].includes(command.type)) {
          this.pickScene.cancel();
        }

        const freshLive = this.live.tosu.status === 'live' && Date.now() - this.receivedAt < 5000;
        const resetCommands = ['next-match', 'clear-records', 'pause', 'resume', 'undo', 'import-streaming'];
        const roomBindingChanged = next.auto.wsUrl !== before.auto.wsUrl ||
          next.auto.profile !== before.auto.profile ||
          next.auto.left !== before.auto.left || next.auto.right !== before.auto.right;

        if (command.type === 'replay-last-map') {
          this.automation.onReplayLastMap();
          this.exScoreEvidence = null;
          this.fmPlayingMods = null;
        } else if (resetCommands.includes(command.type) || roomBindingChanged) {
          this.exScoreEvidence = null;
          this.fmPlayingMods = null;
          if (freshLive && !next.paused) {
            this.automation.rebase(next, this.live.tosu.data, Date.parse(this.live.tosu.updatedAt));
          } else {
            this.automation.reset();
          }
        } else {
          if (next.auto.bp !== before.auto.bp ||
              !sameBpAction(next.bpCursor?.current ?? null, before.bpCursor?.current ?? null) ||
              (next.activePick?.entryId ?? null) !== (before.activePick?.entryId ?? null)) {
            this.automation.invalidate({ bp: true });
          }

          const inRanking = this.automation.baseline?.ipc === 4 || Boolean(this.automation.activeRun?.ranking);
          if (command.type === 'record-map-result') {
            const recorded = next.mapResults.find(r => !before.mapResults.some(old => old.id === r.id));
            const matchesRun = Boolean(this.automation.activeRun && recorded && (
              (recorded.entryId && recorded.entryId === this.automation.activeRun.entryId) ||
              (recorded.beatmapId && recorded.beatmapId === this.automation.activeRun.mapId)
            ));
            if (inRanking || matchesRun) this.automation.markRunManuallyHandled();
            else this.automation.invalidate({ result: true });
          } else if (command.type === 'set-series') {
            if (inRanking) this.automation.markRunManuallyHandled();
            else this.automation.invalidate({ result: true });
          } else if ((command.type === 'update-map-result' || command.type === 'delete-map-result') &&
              command.payload?.id && command.payload.id === this.automation.activeRun?.awardedResultId) {
            this.automation.markRunManuallyHandled();
          } else if (next.auto.results !== before.auto.results) {
            this.automation.invalidate({ result: true });
          }

          if (command.type === 'set-ex' && command.payload?.team !== undefined) {
            this.automation.onManualExChange(next.ex.team);
          } else if (next.ex.team === null && before.ex.team !== null) {
            this.automation.onManualExChange(null);
          }
          if (next.ex.team && !this.exScoreEvidence && freshLive &&
              [1, 2].includes(this.live.tosu.data?.tourney?.ipcState)) {
            this.exScoreEvidence = observeExScores(
              null,
              next,
              this.live.tosu.data,
              Date.now(),
              this.automation.activeRun?.id ?? null,
              this.automation.activeRun?.exMode ?? null,
              this.automation.activeRun?.entryId ?? null,
            );
          }
        }

        const changedPickFirst = next.roll.pickFirst !== before.roll.pickFirst;
        const firstPickFlow = next.bpCursor?.mode === 'roll' ||
          (next.match.custom && next.bpCursor?.mode === 'rule' && next.roll.pickFirst && changedPickFirst);
        if (command.type === 'set-roll' && next.auto.bp &&
            firstPickFlow && next.bpCursor.current?.kind === 'pick' &&
            !next.mapResults.length && !Object.keys(next.picks).length && !next.activePick && !next.paused) {
          this.automation.armInitialPick(next);
        }

        this.emit();
      }
      return this.snapshot();
    });
  }

  sourceStatus(status, sourceToken) {
    return this.enqueue(async () => {
      if (sourceToken !== undefined && sourceToken !== this.sourceToken) return;
      if (status === 'live') return;
      this.pickScene.cancel();
      this.automation.reset();
      this.roomMap = { id: null, at: 0 };
      this.exScoreEvidence = null;
      this.fmPlayingMods = null;
      this.chatHistory.interrupt();
      this.live.tosu = { status, updatedAt: null, data: null };
      this.live.note = ['connecting', 'error', 'disconnected'].includes(status)
        ? '尚未连接 tosu，请确认 tosu 已启动并核对 WebSocket 地址。程序会自动重连，比赛资料与自动化设置已保留。'
        : `等待游戏数据恢复（${status}）；自动化设置不变，恢复后自动建立基线`;
      this.emit();
    });
  }

  frame(frame, now = Date.now(), sourceToken) {
    return this.enqueue(async () => {
      if (sourceToken !== undefined && sourceToken !== this.sourceToken) return this.snapshot();
      const automation = forkObserver(this.automation);
      let roomMap = { ...this.roomMap };
      const receivedAt = Date.now();
      const mapId = frame?.beatmap?.id;
      let mapPushed = false;
      if (Number.isSafeInteger(mapId) && mapId > 0) {
        if (roomMap.id === null) {
          roomMap.id = mapId;
          mapPushed = true;
        } else if (roomMap.id !== mapId) {
          roomMap = { id: mapId, at: now };
          mapPushed = true;
        }
      }

      const runIdBefore = automation.activeRun?.id ?? null;
      const runModeBefore = automation.activeRun?.exMode ?? null;
      const runEntryBefore = automation.activeRun?.entryId ?? null;
      const { state: scoringState } = automation.scoringContext(this.state, frame);
      const exScoreEvidence = observeExScores(this.exScoreEvidence, scoringState, frame, now, runIdBefore, runModeBefore, runEntryBefore);
      const result = automation.ingest(this.state, frame, now, exScoreEvidence);

      if (exScoreEvidence && !exScoreEvidence.runId && automation.activeRun?.id) {
        exScoreEvidence.runId = automation.activeRun.id;
      }

      if (result.state !== this.state) {
        await this.save(result.state);
      }

      this.automation.restoreEvidence(automation.checkpoint());
      this.roomMap = roomMap;
      this.receivedAt = receivedAt;
      this.exScoreEvidence = exScoreEvidence;
      this.fmPlayingMods = observeFmPlayingMods(this.fmPlayingMods, result.state, frame, now, this.automation.activeRun?.id ?? null, this.automation.activeRun?.entryId ?? null);
      this.live.tosu = { status: 'live', updatedAt: new Date(now).toISOString(), data: frame };
      this.live.chat = this.chatHistory.observe(frame);
      if (mapPushed) this.pickScene.observeRoomMap(this.state, mapId);
      this.live.note = result.note;
      this.emit();
      return this.snapshot();
    });
  }
}
