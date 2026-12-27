import { randomUUID } from 'node:crypto';
import { tosuRoomTeams } from '../../src/tosu.js';
import { resultFacts } from './room-facts.js';
import { competitionScore, easyMod } from './scoring.js';
import { poolEntryForFrame } from './ex-scoring.js';
import { createLdcRunLock, LDC_S2_RULE } from './ldc-s2.js';
import {
  observedTransition,
  observation,
  entryOf,
  seriesComplete,
  isTiebreakerScore,
  automaticResultEligible,
  SessionRejection,
} from './model.js';

// Server-owned volatile observer. Continuity never enters persisted state:
// reconnect/restart/unpause always establishes a clean baseline without blocking.
export class RoomAutomation {
  constructor() {
    this.reset();
  }

  checkpoint() {
    return structuredClone({ ...this });
  }

  restoreEvidence(checkpoint) {
    Object.assign(this, checkpoint);
  }

  reset() {
    this.sourceRoom = null;
    this.baseline = null;
    this.lastAt = null;
    this.readyMapId = null;
    this.pendingMap = null;
    this.activeRun = null;
    this.scoreCandidate = null;
    this.presentation = null;
    this.initialPick = null;
    this.rankingSwitchedMapId = null;
    this.suppressRoomReturn = false;
    this.preserveExOnRoomReturn = false;
    this.notice = null;
  }

  armInitialPick(state) {
    if (state.bpCursor?.current?.kind === 'pick') {
      this.initialPick = { sessionId: state.id };
    }
  }

  invalidate({ bp = false, result = false } = {}) {
    if (bp) {
      this.pendingMap = null;
      this.initialPick = null;
    }
    if (result) {
      this.scoreCandidate = null;
    }
  }

  markRunManuallyHandled() {
    this.scoreCandidate = null;
    if (this.activeRun) {
      this.activeRun.awardedResultId = null;
      this.activeRun.retracted = true;
    }
  }

  scoringContext(state, frame) {
    const run = this.activeRun;
    if (!run?.awardedResultId || frame?.tourney?.ipcState !== 4 || frame.beatmap?.id !== run.mapId) return { state };
    const awarded = state.mapResults.find(result => result.id === run.awardedResultId);
    if (awarded?.source !== 'tosu') return { state };

    // During Ranking the operator can already prepare the next Pick and EX.
    // Let poolEntryForFrame resolve the run's entryId even for a shared beatmap.
    return {
      state: { ...state, activePick: null, ex: { ...state.ex, team: run.fixedEx ? awarded.exTeam : null } },
      awarded,
    };
  }

  onManualExChange(nextExTeam) {
    if (nextExTeam === null) {
      this.preserveExOnRoomReturn = false;
    } else if (this.baseline?.ipc === 4 || this.presentation?.ipc === 4) {
      this.preserveExOnRoomReturn = true;
    }
  }

  onReplayLastMap() {
    this.activeRun = null;
    this.scoreCandidate = null;
    this.pendingMap = null;
    this.preserveExOnRoomReturn = false;
    this.suppressRoomReturn = this.baseline?.ipc === 4 || this.presentation?.ipc === 4;
  }

  rebase(state, frame, now) {
    const sourceRoom = this.sourceRoom;
    const presentation = this.presentation;
    this.reset();
    this.sourceRoom = sourceRoom;
    const room = frame?.tourney;
    const mapId = frame?.beatmap?.id;
    if (!state.paused && state.auto.scenes && presentation?.sessionId === state.id &&
        presentation.left === state.auto.left && presentation.right === state.auto.right &&
        room?.teams?.left === state.auto.left && room?.teams?.right === state.auto.right) {
      this.presentation = presentation;
    }
    if (!state.paused && tosuRoomTeams(frame) && [0, 1, 2, 3, 4].includes(room?.ipcState) &&
        Number.isSafeInteger(mapId) && mapId > 0) {
      this.baseline = { mapId, ipc: room.ipcState };
      this.readyMapId = [1, 2].includes(room.ipcState) ? mapId : null;
      this.lastAt = now;
    }
  }

  ingest(state, frame, now = Date.now(), exScoreEvidence = null) {
    // Pipeline 1: Room binding (always syncs tosu room teams, never holds/locks).
    const teams = tosuRoomTeams(frame);
    let bindingChanged = false;
    if (teams) {
      bindingChanged = state.auto.profile !== 'stable-tourney' ||
        state.auto.left !== teams.left || state.auto.right !== teams.right;
      const namesChanged = state.match.teams.a.name !== teams.left || state.match.teams.b.name !== teams.right;
      const changedRoom = Boolean(this.sourceRoom && (this.sourceRoom.left !== teams.left || this.sourceRoom.right !== teams.right));
      if (bindingChanged || namesChanged) {
        state = observedTransition(
          state,
          observation(state, 'bind-room', teams),
          `自动读取 tosu 房间与播出队名：${teams.left} / ${teams.right}`,
          randomUUID(),
          { undo: false },
        );
        if (bindingChanged) {
          const initialPick = this.initialPick;
          this.reset();
          if (!changedRoom) this.initialPick = initialPick;
        }
      }
    }
    this.sourceRoom = teams;

    if (!teams) {
      return { state, note: '等待 tosu 提供赛事房间队名；收到后自动跟随，无需手动填写' };
    }
    if (state.paused) {
      this.reset();
      this.sourceRoom = teams;
      return { state, note: '明确暂停中，结束暂停后自动建立基线' };
    }

    const config = state.auto;
    if (!(config.bp || config.scenes || config.results)) {
      this.reset();
      this.sourceRoom = teams;
      return { state, note: '自动跟随已明确关闭' };
    }

    const room = frame?.tourney;
    const ipc = room?.ipcState;
    const mapId = frame?.beatmap?.id;
    const validIpc = [0, 1, 2, 3, 4].includes(ipc);
    const validMap = Number.isSafeInteger(mapId) && mapId > 0;
    const bound = config.profile === 'stable-tourney' && config.left && config.right &&
      room?.teams?.left === config.left && room?.teams?.right === config.right && validIpc;

    if (!bound || !validMap) {
      return { state, note: '等待完整房间与谱面信号' };
    }

    if (this.lastAt !== null && (now - this.lastAt > 5000 || now < this.lastAt)) {
      this.reset();
      this.sourceRoom = teams;
    }
    this.lastAt = now;

    if (this.initialPick && ipc !== 0) {
      const intent = this.initialPick;
      this.initialPick = null;
      if (intent.sessionId === state.id && config.bp && [1, 2].includes(ipc) &&
          state.bpCursor?.current?.kind === 'pick' && !state.mapResults.length &&
          !Object.keys(state.picks).length && !state.activePick) {
        this.pendingMap = { mapId, at: now, frames: 0, eventId: randomUUID(), initial: true };
      }
    }

    const previousPresentation = this.presentation;
    this.presentation = { ipc, mapId, sessionId: state.id, left: config.left, right: config.right };

    if (!this.baseline) {
      this.baseline = { mapId, ipc };
      this.readyMapId = [1, 2].includes(ipc) ? mapId : null;
      let resumedRun = false;
      if (!bindingChanged && ipc === 3 && !state.warmup && state.ex.team === null && state.activePick?.started === true) {
        const pickedEntry = entryOf(state, state.activePick.entryId);
        if (pickedEntry?.beatmapId === mapId && !state.mapResults.some(r => r.entryId === pickedEntry.id)) {
          this.activeRun = {
            id: randomUUID(),
            mapId,
            entryId: pickedEntry.id,
            startedAt: now,
            exMode: state.match.mode,
            ranking: null,
            awardedResultId: null,
            awardedFinalScore: null,
            fixedEx: false,
            confirmedPlayers: null,
            retracted: false,
            players: new Map(),
            ldcLock: createLdcRunLock(state.match?.ldcS2, frame),
            resumed: true,
          };
          recordPlayingPlayers(this.activeRun.players, room.players);
          resumedRun = true;
        }
      }
      if (config.scenes && ipc === 3 && !state.warmup && !seriesComplete(state) && !state.winnerConfirmed &&
          (state.scene !== 'playing' || state.sceneOverride)) {
        state = observedTransition(
          state,
          observation(state, 'scene', { scene: 'playing' }),
          '房间正在 Playing：自动跟随播出画面',
          randomUUID(),
          { undo: false },
        );
      }
      if (!this.pendingMap) {
        const baseNote = ipc === 3
          ? (resumedRun ? '已重新连上同图 Playing，继续追踪本局自动计胜' : '正在接收 Playing 实时队分；中途接入不补记胜负')
          : '已建立房间基线，等待新的换图 / Playing 转换';
        return { state, note: state.sceneOverride ? `保持所选画面，实时数据继续更新。${baseNote}` : baseNote };
      }
    }

    const prevMapId = this.baseline.mapId;
    const prevIpc = this.baseline.ipc;
    let note = this.notice || '自动跟随房间';

    // Map change detection & EX auto-clear when switching to a different beatmapId.
    if (mapId !== prevMapId) {
      this.baseline.mapId = mapId;
      this.pendingMap = [1, 2].includes(ipc)
        ? { mapId, at: now, frames: 1, eventId: randomUUID() }
        : null;
      this.rankingSwitchedMapId = ipc === 4 ? mapId : null;
      this.readyMapId = null;
      this.notice = null;

      const pickedEntry = state.activePick ? entryOf(state, state.activePick.entryId) : null;
      const newEntry = poolEntryForFrame(state, frame);
      if (state.ex.team !== null && (newEntry?.mod === 'TB' || !pickedEntry || pickedEntry.beatmapId !== mapId)) {
        this.preserveExOnRoomReturn = false;
        state = observedTransition(
          state,
          observation(state, 'clear-ex'),
          '房间已切换谱面：自动关闭本图 EX',
          randomUUID(),
          { undo: false },
        );
      }

      if (this.activeRun && this.activeRun.mapId !== mapId) {
        this.activeRun = null;
        this.scoreCandidate = null;
      }
    }

    // Pipeline 3a: Leaving Ranking(4) -> Idle/Ready(1/2).
    if (prevIpc === 4 && [1, 2].includes(ipc)) {
      const preserveEx = this.preserveExOnRoomReturn;
      this.preserveExOnRoomReturn = false;
      this.activeRun = null;
      this.scoreCandidate = null;
      if (this.suppressRoomReturn) {
        this.suppressRoomReturn = false;
      } else if (!state.warmup) {
        const keepActivePick = Boolean(state.activePick && !state.activePick.started);
        const clearActivePick = Boolean(state.activePick && !keepActivePick);
        const clearEx = Boolean(state.ex.team !== null && !preserveEx);
        const shouldAdvanceCursor = Boolean(!keepActivePick && !seriesComplete(state) && !state.winnerConfirmed &&
          state.bpCursor && !state.bpCursor.current && !isTiebreakerScore(state));
        const shouldSwitchScene = Boolean(!seriesComplete(state) && !state.winnerConfirmed &&
          config.scenes && (state.scene !== 'mappool' || state.sceneOverride));
        if (clearEx || state.skipNextAutoAward || clearActivePick || shouldAdvanceCursor || shouldSwitchScene) {
          state = observedTransition(
            state,
            observation(state, 'room-return', { clearEx, clearActivePick, advanceCursor: !keepActivePick }),
            'tosu 离开 Ranking 返回房间：自动回到图池并重置当局状态',
            randomUUID(),
            { undo: false },
          );
          note = '已返回房间，自动回到图池';
        }
      }
      if (this.rankingSwitchedMapId === mapId && !this.pendingMap) {
        this.pendingMap = { mapId, at: now, frames: 1, eventId: randomUUID() };
      }
      this.rankingSwitchedMapId = null;
    }

    // Pipeline 2: Auto BP & lobby pre-start Pick replacement (400ms debounce, >= 2 frames).
    if (mapId === prevMapId && this.pendingMap) {
      const pending = this.pendingMap;
      pending.frames++;
      if (pending.initial && ![1, 2].includes(ipc)) {
        this.pendingMap = null;
        note = '首图尚未确认选图就已离开准备状态';
      } else if (now - pending.at >= config.mapDebounceMs && pending.frames >= 2) {
        this.pendingMap = null;
        if ([1, 2].includes(ipc) && config.bp && !state.warmup && !seriesComplete(state) && !state.winnerConfirmed) {
          const matches = state.pool.filter(e => e.beatmapId === mapId);
          const entry = matches.length === 1 ? matches[0] : null;
          if (!entry) {
            note = matches.length > 1 ? '同一谱面对应多个槽位，请手动选择条目' : '房间谱面不在本场图池中';
          } else if (entry.mod === 'TB') {
            note = '房间已切换至 TB 决胜图，等待开打';
          } else if (state.activePick && !state.activePick.started && entry.id !== state.activePick.entryId) {
            try {
              state = observedTransition(
                state,
                observation(state, 'replace-pick', { entryId: entry.id }),
                `准备期换图：自动替换 Pick 为 ${entry.label}`,
                pending.eventId,
              );
              note = `准备期换图已自动替换为 ${entry.label}`;
            } catch (error) {
              if (!(error instanceof SessionRejection)) throw error;
              note = error.message;
            }
          } else if (!state.activePick && state.bpCursor?.current) {
            if (state.bpCursor.current.kind === 'pick' && isTiebreakerScore(state)) {
              note = '已达决胜比分，停止普通 Pick 分配，等待 TB 开打';
            } else {
              try {
                state = observedTransition(
                  state,
                  observation(state, 'confirm-bp', { entryId: entry.id }),
                  `房间换图 ${entry.label} · 按 BP 顺位自动记录`,
                  pending.eventId,
                );
              } catch (error) {
                if (!(error instanceof SessionRejection)) throw error;
                note = error.message;
              }
            }
          }
        }
        this.notice = note === '自动跟随房间' ? null : note;
      } else {
        note = '等待换图稳定';
      }
    }

    // Pipeline 3b: Ready tracking, mid-game abort recovery, Run start, Playing scene follow.
    if ([1, 2].includes(ipc)) {
      if (this.activeRun && !this.activeRun.ranking && !this.activeRun.awardedResultId) {
        // Mid-game abort (Playing -> Idle/Ready without Ranking): clear memory run, keep ex.team intact.
        this.activeRun = null;
        this.scoreCandidate = null;
        note = '本局中途返回房间：已重置计时并保留 EX 与选图，重新开打即可继续';
      }
      this.readyMapId = mapId;
    } else if (ipc === 3) {
      this.suppressRoomReturn = false;
      this.preserveExOnRoomReturn = false;
      if (!this.activeRun && this.readyMapId === mapId && !state.warmup) {
        const runEntry = poolEntryForFrame(state, frame);
        this.activeRun = {
          id: randomUUID(),
          mapId,
          entryId: runEntry?.id ?? null,
          startedAt: now,
          exMode: state.match.mode,
          ranking: null,
          awardedResultId: null,
          awardedFinalScore: null,
          fixedEx: false,
          confirmedPlayers: null,
          retracted: false,
          players: new Map(),
          ldcLock: createLdcRunLock(state.match?.ldcS2, frame),
        };
        recordPlayingPlayers(this.activeRun.players, room.players);
        this.readyMapId = null;
        this.scoreCandidate = null;
      } else if (this.activeRun && this.activeRun.mapId === mapId) {
        if (!this.activeRun.entryId) {
          this.activeRun.entryId = poolEntryForFrame(state, frame)?.id ?? null;
        }
        if (this.activeRun.ranking) {
          // A correction is only valid for the Ranking in which it was entered.
          if (this.activeRun.ldcLock) delete this.activeRun.ldcLock.refereeScores;
          // Brief Ranking blip returned to Playing.
          this.activeRun.ranking = null;
          this.scoreCandidate = null;
        }
        this.activeRun.players ??= new Map();
        recordPlayingPlayers(this.activeRun.players, room.players);
      }

      const playingEvent = !previousPresentation || previousPresentation.ipc !== 3 || previousPresentation.mapId !== mapId;
      const pickedEntry = state.activePick ? entryOf(state, state.activePick.entryId) : null;
      const waitingOtherPick = Boolean(state.activePick && pickedEntry && pickedEntry.beatmapId !== mapId);
      const alreadyFinished = waitingOtherPick && state.mapResults.some(r => r.beatmapId === mapId);
      const needsMarkStarted = Boolean(state.activePick && !state.activePick.started &&
        (!pickedEntry || pickedEntry.beatmapId === mapId));
      const needsScene = Boolean(config.scenes && playingEvent && !alreadyFinished &&
        !state.warmup && !seriesComplete(state) && !state.winnerConfirmed &&
        (state.scene !== 'playing' || state.sceneOverride));

      if ((needsMarkStarted && !alreadyFinished && !state.warmup) || needsScene) {
        state = observedTransition(
          state,
          observation(state, 'start-play', { beatmapId: mapId }),
          'tosu 进入 Playing：自动切换比赛画面',
          randomUUID(),
          { undo: false },
        );
      }
    } else if (ipc === 4 && !this.activeRun) {
      this.readyMapId = null;
    }

    // Pipeline 4: Auto Result Awarding & post-award late score-change auto-retraction.
    if (ipc === 4 && this.activeRun && this.activeRun.mapId === mapId) {
      const { state: scoringState, awarded } = this.scoringContext(state, frame);
      const runPlayers = this.activeRun.players ?? null;
      const calculation = competitionScore(scoringState, frame, exScoreEvidence, undefined, this.activeRun.exMode, this.activeRun.id, this.activeRun.entryId, runPlayers, this.activeRun.ldcLock ?? null);
      const entries = this.activeRun.ldcLock?.refereeScores;
      if (entries) {
        for (const uid of Object.keys(entries)) {
          if (!calculation.players.some(p => p.osuId === Number(uid) && p.refereeConfirmed)) delete entries[uid];
        }
      }
      const fixedEx = calculation.rule === 'ex-slots';
      const totals = calculation.totalScore;
      const clients = (room.players || []).filter(p => p.osuId > 0);

      if (this.activeRun.awardedResultId) {
        if (awarded && fixedEx === this.activeRun.fixedEx) {
          const confirmed = this.activeRun.confirmedPlayers;
          const activePlayers = this.activeRun.fixedEx ? calculation.players : clients;
          const sameClients = Boolean(confirmed?.scores &&
            activePlayers?.length === confirmed.scores.size &&
            activePlayers.every(p => confirmed.scores.has(`${p.side}:${p.osuId}`)));
          const scoreOf = p => (this.activeRun.fixedEx ? p.rawScore : p.score);
          const changedClientScore = sameClients && activePlayers.some(p =>
            Number.isSafeInteger(scoreOf(p)) && scoreOf(p) > 0 &&
            scoreOf(p) !== confirmed.scores.get(`${p.side}:${p.osuId}`),
          );
          const clearedDisplay = !this.activeRun.fixedEx && room.scoreVisible === false &&
            room.totalScore.left === 0 && room.totalScore.right === 0 && !changedClientScore;
          const changedTotals = !clearedDisplay && (
            (!this.activeRun.fixedEx && confirmed?.totalScore &&
              (room.totalScore.left !== confirmed.totalScore.left || room.totalScore.right !== confirmed.totalScore.right) &&
              (room.totalScore.left > 0 || room.totalScore.right > 0)) ||
            changedClientScore ||
            (totals.left !== null && totals.right !== null &&
              (totals.left !== awarded.finalScore?.a || totals.right !== awarded.finalScore?.b))
          );

          if (changedTotals) {
            state = observedTransition(
              state,
              observation(state, 'retract-auto-result', { resultId: awarded.id }),
              '自动计胜后成绩仍有变化：已自动撤回本次计胜与 EX 扣除（不阻塞流程）',
              randomUUID(),
            );
            this.activeRun.awardedResultId = null;
            this.activeRun.retracted = true;
            note = '成绩仍在变化，已自动撤回本次计胜，请核对后手动记胜';
            this.notice = note;
          }
        }
      } else if (!this.activeRun.retracted) {
        if (!this.activeRun.ranking && prevIpc === 3) {
          this.activeRun.ranking = { at: now, frames: 0 };
        }
        if (this.activeRun.ranking) {
          this.activeRun.ranking.frames++;
          const signature = JSON.stringify(fixedEx ? [totals, calculation.players] : calculation);
          if (!this.scoreCandidate || this.scoreCandidate.signature !== signature) {
            this.scoreCandidate = { left: totals.left, right: totals.right, calculation, signature, at: now, frames: 1 };
          } else {
            this.scoreCandidate.frames++;
          }

          if (calculation.rule === LDC_S2_RULE && !calculation.autoAwardAllowed) {
            note = calculation.closeMarginBlocked && calculation.reason
              ? calculation.reason
              : calculation.estimated && !calculation.allowEstimateAutoAward
                ? 'LDC S2 V3.1 预估模式不自动判胜；请核对贡献后由裁判确认并手动记胜'
                : (calculation.reason || 'LDC S2 原分或阵容待核对，暂不自动判胜；请核对后手动记胜');
          } else if (config.results && !state.warmup && !state.paused && !seriesComplete(state) &&
              !state.winnerConfirmed && !state.skipNextAutoAward) {
            const rankingStable = this.activeRun.ranking.frames >= 2 &&
              now - this.activeRun.ranking.at >= config.rankingDebounceMs;
            const scoreStable = this.scoreCandidate.frames >= 2 &&
              now - this.scoreCandidate.at >= config.rankingDebounceMs;
            const validScores = [this.scoreCandidate.left, this.scoreCandidate.right].every(n => Number.isSafeInteger(n) && n >= 0) &&
              this.scoreCandidate.left !== this.scoreCandidate.right;

            if (rankingStable && scoreStable && validScores) {
              let matchedEntry = null;
              let poolOk = true;
              if (state.pool.length > 0) {
                matchedEntry = poolEntryForFrame(state, frame, this.activeRun.entryId);
                if (!matchedEntry) {
                  poolOk = false;
                  const count = state.pool.filter(e => e.beatmapId === mapId).length;
                  note = count > 1
                    ? '同一谱面对应多个图池条目，跳过自动计胜'
                    : '房间谱面不在本场图池中，跳过自动计胜（防漏开热身误加分）';
                }
              }

              const evidence = resultFacts(fixedEx ? { players: calculation.players, totalScore: totals } : room, fixedEx ? null : runPlayers);
              if (poolOk && automaticResultEligible(state, evidence)) {
                const payload = {
                  entryId: matchedEntry?.id ?? null,
                  beatmapId: mapId,
                  mod: matchedEntry?.mod ?? null,
                  label: matchedEntry?.label || frame.beatmap?.title || `谱面 ${mapId}`,
                  title: matchedEntry?.title || frame.beatmap?.title || '',
                  scores: { left: this.scoreCandidate.left, right: this.scoreCandidate.right },
                  evidence,
                  scoring: this.scoreCandidate.calculation,
                };
                const next = observedTransition(
                  state,
                  observation(state, 'confirm-result', payload),
                  `tosu 最终队分 ${payload.scores.left}:${payload.scores.right} · 自动计胜`,
                  randomUUID(),
                );
                if (next !== state) {
                  state = next;
                  const savedResult = matchedEntry
                    ? state.mapResults.find(r => r.entryId === matchedEntry.id)
                    : state.mapResults.at(-1);
                  this.activeRun.entryId = matchedEntry?.id ?? this.activeRun.entryId;
                  this.activeRun.awardedResultId = savedResult?.id ?? null;
                  this.activeRun.awardedFinalScore = savedResult?.finalScore ?? null;
                  this.activeRun.fixedEx = fixedEx;
                  this.activeRun.confirmedPlayers = fixedEx
                    ? { scores: new Map(calculation.players.map(p => [`${p.side}:${p.osuId}`, p.rawScore])) }
                    : { totalScore: { ...room.totalScore }, scores: new Map(clients.map(p => [`${p.side}:${p.osuId}`, p.score])) };
                  note = '本局已按最终队分自动计胜；可撤回、修改胜方或调整系列分';
                  this.notice = note;
                }
              } else if (poolOk) {
                note = '本图分数或赛制尚不满足自动计胜条件';
              }
            } else {
              note = '成绩还未确认，暂不加分；请等待全部结束，必要时人工核对胜方';
            }
          }
        }
      }
    } else if (ipc !== 4) {
      this.scoreCandidate = null;
    }

    this.baseline.ipc = ipc;
    if (state.sceneOverride) {
      note = `${config.scenes ? '画面人工覆盖中，下一次有效换图 / 比赛开始 / 结算时自动接回。' : '自动选画面已关闭，保持人工画面；比赛数据跟随继续。'}${note}`;
    }
    return { state, note };
  }
}

function recordPlayingPlayers(store, players) {
  if (!store || !Array.isArray(players)) return;
  for (const player of players) {
    if (!(player?.osuId > 0) || !['left', 'right'].includes(player.side)) continue;
    const key = `${player.side}:${player.osuId}`;
    const prev = store.get(key);
    const ez = easyMod(player.mods);
    const score = Number.isSafeInteger(player.score) && player.score >= 0 ? player.score : (prev?.score ?? null);
    const judgements = Number.isSafeInteger(player.judgements) && player.judgements >= 0 ? player.judgements : (prev?.judgements ?? null);
    store.set(key, {
      osuId: player.osuId,
      side: player.side,
      score,
      judgements,
      ez: ez !== null ? ez : (prev?.ez ?? null),
    });
  }
}
