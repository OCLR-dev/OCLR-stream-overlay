import { onMounted, onUnmounted, ref, shallowRef } from 'vue';
import type { MatchMode, MatchStage, Team } from './model';

export function commandErrorMessage(message: unknown) {
  if (message === '未知会话命令') return '本机服务尚未更新，请重启服务后刷新页面。比赛记录会保留。';
  return typeof message === 'string' && message ? message : '操作未应用';
}

export interface PoolEntry { id: string; beatmapId: number; setId?: number; mod: string; label: string; title: string; artist: string; difficulty: string }
export interface MatchTeam { id: string | null; name: string; roster: { name: string; osuId: number | null; tier?: number }[] }
export type SeriesRule = { type: 'first_to'; wins: number } | { type: 'fixed_maps'; count: number; allowDraw?: boolean };
export interface ExhibitionRules {
  roundName: string; series: SeriesRule | null; tiedMapPolicy: 'require_replay' | 'count_as_draw' | null; autoResults: boolean;
}
interface StreamingFixture {
  id: string; label: string; roundName?: string; scheduledAt: string; exhibition?: boolean; home: MatchTeam | null; away: MatchTeam | null;
}
export interface BpAction { id: string; kind: 'ban' | 'pick'; team: Team; slot: number | null; ordinal?: number }
export type BpPhase = 'ban1' | 'pick1' | 'ban2' | 'pick2';
export interface Round { id: string; replayOf?: string; entryId: string; pickedBy: Team | null; status: 'prepared' | 'playing' | 'ranking' | 'recorded' | 'void'; winner: Team | null; runId: string | null; source: string; resultSource?: string; autoProtected?: boolean; finalScore: { a: number | null; b: number | null } | null; scoreCalculation?: CompetitionScore; exTeam: Team | null }
export interface PoolMark { entryId: string; status: 'open' | 'banned' | 'picked'; team: Team | null }
export interface Session {
  schema: number; id: string; version: number; warmup?: boolean;
  match: { title: string; edition: string | null; fixtureId: string | null; poolId: string | null; provenance: string;
    custom?: boolean; stageName?: string; bestOf?: number | null; bpRule?: string; bpPreset?: string | null; stage: MatchStage; mode: MatchMode; source: '4x3' | '16x9'; teams: Record<Team, MatchTeam>; exhibition?: ExhibitionRules };
  exhibition?: { limit: number; played: number; complete: boolean; winner: Team | null; draw: boolean };
  poolChoice?: { team: Team; kind: 'ban' | 'pick' } | null;
  pool: PoolEntry[]; poolMarks?: PoolMark[]; phase: 'arrival' | 'roll' | 'bp' | 'playing' | 'winner'; scene: string; returnScene: string | null; paused: boolean; sceneOverride: { scene: string; until: 'next-match-event' } | null;
  arrived: Record<Team, boolean>; ready: Record<Team, boolean>;
  roll: { a: number | null; b: number | null; winner: Team | null; pickFirst: Team | null; banFirst: Team | null };
  action: BpAction | null; queue: BpAction[]; planVerification?: string | null; bans: Record<Team, [string | null, string | null]>;
  emptyBans?: Record<Team, [boolean, boolean]>;
  bp?: { preset?: string | null; retract?: { canRetract: boolean; reason: string | null; actionId: string | null; selectionId: string | null }; phases?: BpPhase[]; current: BpAction | null; next: BpAction | null; waiting: string | null; stopped: boolean; mode: string; phase?: BpPhase | null; canStart?: boolean; canApply: boolean; canReplace: boolean; rollChanged: boolean; tiebreaker?: { eligible: boolean; active: boolean; canPrepare: boolean; reason: string } };
  auto: { wsUrl?: string | null; bp: boolean; scenes: boolean; results: boolean; profile: string; left: string; right: string; mapDebounceMs: number; rankingDebounceMs: number };
  bpHistory?: { actionId: string; kind: string; retracted?: boolean }[];
  rounds: Round[]; currentRoundId: string | null; winner: Team | null;
  winnerPending?: { team: Team; endsAt: number } | null;
  incident?: { kind: 'prestart-abort' | 'abort' | 'player-disconnect' | 'spectator' | 'unverified'; roundId: string; reason: string; source: string; at: string } | null;
  series: Record<Team, number>; seriesAdjustment: Record<Team, number>;
  ex: { team: Team | null; remaining: Record<Team, number> }; pauseType: 'normal' | 'technical' | 'tactical';
  pauseTimer?: { durationSeconds: number; endsAt: number } | null;
  resumeAt?: number | null;
  history: { id: string; at: string; version: number; message: string; source: string; changes?: { type: string; attemptId?: string; resultId?: string; winner?: Team; scores?: { left: number; right: number } }[] }[]; canUndo: boolean;
}
export type BeatmapRange = { min: number; max: number } | null;
export type BeatmapRanges = Record<'stars' | 'cs' | 'hp' | 'ar' | 'od' | 'bpm' | 'clockRate', BeatmapRange>;
export interface BeatmapStats {
  clockRate?: number | null;
  ranges?: BeatmapRanges;
  availability?: 'ready' | 'mixed' | 'missing' | 'mismatched';
  stars: { total: number | null }; cs: { converted: number | null }; hp: { converted: number | null };
  ar: { converted: number | null }; od: { converted: number | null }; bpm: { common: number | null };
}
// Cached messages have a server-owned ID; raw/older tosu services may omit it.
export interface RoomChatLine { id?: string; team?: string; name?: string; message?: string; timestamp?: string }
export interface RoomPlayer { ipcId: number | null; side: 'left' | 'right' | null; osuId: number | null; name: string | null }
export interface CompetitionScore {
  rule: 'client' | 'unknown' | 'fm-ez-v1' | 'ex-slots';
  fm?: boolean;
  entryId?: string;
  players?: { ipcId?: number; osuId: number; side: 'left' | 'right' | null; mods: string | null; rawScore: number | null; score: number | null }[];
  totalScore: { left: number | null; right: number | null };
  rawTotalScore: { left: number | null; right: number | null };
  reason: string | null;
}
export interface RoomReview {
  kind: 'pick' | 'tb'; stage: 'ready' | 'playing' | 'ranking' | 'finished'; roundId: string | null;
  unavailableReason?: string | null; entryId: string | null; roomLabel: string; preparedLabel: string | null;
}
export interface Envelope {
  snapshotOrder?: { epoch: string; seq: number };
  streamingImportNeedsInitialization?: boolean;
  roomReview?: RoomReview | null;
  canConfirmReplayFinish?: boolean;
  startupChoice?: string | null;
  session: Session; persistence: string;
  live: {
    chat?: { sessionId: string; generation: number; lines: RoomChatLine[] };
    streaming?: { status: string; edition: string | null; updatedAt: string | null; error: string | null; afterFixtureId?: string | null; hasMore?: boolean;
      tasks?: { nextFixture: StreamingFixture }[];
      data: null | { nextFixture: StreamingFixture | null;
        stage: null | { roundName: string; playersPerTeam?: number | null; mode?: string; scoringRules?: SeriesRule | null }; mappools: { id: string; name: string }[] } };
    sources?: { launcherTosu?: boolean; tosu: 'simulated' | 'live'; oclr: 'remote-read-only' | 'offline-fixture' | 'disabled-custom' };
    note: string;
    oclr: { status: string; updatedAt: string | null; error: string | null };
    tosu: { status: string; updatedAt: string | null; data: null | {
      beatmap: { id: number | null; title: string | null; artist?: string | null; difficulty?: string | null;
        time: { current: number | null; firstObject: number | null; lastObject: number | null };
        stats: BeatmapStats | null; tourneyStats?: BeatmapStats | null; rankingStats?: BeatmapStats | null };
      tourney: null | { teams: { left: string | null; right: string | null }; ipcState: number | null; scoreVisible?: boolean | null;
        totalScore: { left: number | null; right: number | null }; competitionScore?: CompetitionScore; chat: RoomChatLine[] | null; players?: RoomPlayer[] }
    } };
  };
  catalog: null | { edition: string | null; kind?: string; warnings?: string[]; capturedOn?: string | null; teams: MatchTeam[]; pools: { id: string; name: string; entries: PoolEntry[] }[];
    fixtures: { id: string; label: string; roundName: string; exhibition?: boolean; home: { team?: { id: string } | null }; away: { team?: { id: string } | null }; pool: { id: string } | null }[] };
}

export function useSession() {
  const snapshot = shallowRef<Envelope | null>(null);
  const connection = ref('connecting');
  const error = ref('');
  const busy = ref(false);
  const presentationEpoch = ref(0);
  let events: EventSource | undefined;
  let lastReceived = 0;
  let watchdog: ReturnType<typeof setInterval>;
  let disposed = false;
  // The console preview shares its parent's existing SSE snapshot. Opening extra
  // consoles must not double long-lived HTTP connections and starve commands.
  let embeddedPreview = false;
  try { embeddedPreview = window.parent !== window && window.parent.location.origin === location.origin && window.parent.location.pathname === '/control'; } catch { /* Standalone output owns its SSE. */ }
  // Every accepted stream snapshot or transport loss invalidates in-flight
  // HTTP updates, including legacy/error envelopes that cannot prove ordering.
  let authorityGeneration = 0;
  let latestOrder: Envelope['snapshotOrder'];
  const orderOf = (value: Envelope) => {
    const order = value.snapshotOrder;
    return order && typeof order.epoch === 'string' && order.epoch && Number.isSafeInteger(order.seq) && order.seq > 0 ? order : undefined;
  };
  const receiveAuthority = (sessionChanged = false) => {
    if (connection.value !== 'synced' || sessionChanged) presentationEpoch.value += 1;
    lastReceived = Date.now(); connection.value = 'synced';
  };
  const apply = (value: Envelope, authoritative: boolean) => {
    if (disposed) return;
    const order = orderOf(value);
    if (order && latestOrder?.epoch === order.epoch) {
      if (order.seq < latestOrder.seq) return;
      if (order.seq === latestOrder.seq) {
        // Parent previews periodically resend their current snapshot as a
        // heartbeat. Refresh only transport health, never duplicate content.
        if (authoritative) receiveAuthority();
        return;
      }
    } else {
      // Only the ordered stream (or its parent preview) can establish a new
      // server lifetime. An old HTTP response must never switch it back.
      if (!authoritative && order?.epoch !== latestOrder?.epoch) return;
      const newEpoch = order && latestOrder && order.epoch !== latestOrder.epoch;
      if (!newEpoch && snapshot.value?.session.id === value.session.id && value.session.version < snapshot.value.session.version) return;
    }
    if (authoritative) {
      authorityGeneration += 1;
      receiveAuthority(snapshot.value?.session.id !== value.session.id);
    }
    if (order) latestOrder = order;
    snapshot.value = value;
  };
  const disconnect = (status = 'disconnected') => {
    if (disposed) return;
    authorityGeneration += 1;
    connection.value = status;
  };
  const previewMessage = (event: MessageEvent) => {
    if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== 'oclr-session-preview') return;
    if (event.data.connection === 'synced' && event.data.snapshot?.session) apply(event.data.snapshot, true);
    else disconnect();
  };
  onMounted(() => {
    document.body.dataset.sessionTransport = embeddedPreview ? 'parent-preview' : 'sse';
    watchdog = setInterval(() => {
      if (Date.now() - lastReceived > 20000) disconnect();
    }, 2000);
    if (embeddedPreview) {
      window.addEventListener('message', previewMessage);
      window.parent.postMessage({ type: 'oclr-preview-ready' }, location.origin);
      return;
    }
    events = new EventSource('/api/session/events');
    events.addEventListener('snapshot', event => {
      try { apply(JSON.parse((event as MessageEvent).data), true); } catch { disconnect('error'); }
    });
    events.addEventListener('heartbeat', () => { if (!disposed) { lastReceived = Date.now(); connection.value = 'synced'; } });
    events.onerror = () => { if (!disposed) { presentationEpoch.value += 1; disconnect(); } };
  });
  onUnmounted(() => { disposed = true; events?.close(); clearInterval(watchdog); window.removeEventListener('message', previewMessage); });

  const command = async (type: string, payload: unknown = {}) => {
    if (disposed || embeddedPreview || busy.value || !snapshot.value || connection.value !== 'synced') return false;
    const generation = authorityGeneration;
    busy.value = true; error.value = '';
    // One ID for this attempt; a lost response is never silently retried as a new action.
    const request = { id: crypto.randomUUID(), version: snapshot.value.session.version, type, payload };
    try {
      const response = await fetch('/api/session/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(60000) });
      const value = await response.json();
      const current = !disposed && generation === authorityGeneration;
      if (current && value.snapshot) apply(value.snapshot, false);
      if (!response.ok) throw new Error(commandErrorMessage(value.error?.message));
      if (current) apply(value, false);
      return true;
    } catch (reason) {
      if (!disposed) error.value = reason instanceof Error ? reason.message : '请求失败，请核对操作记录后重试';
      return false;
    } finally { if (!disposed) busy.value = false; }
  };
  return { snapshot, connection, error, busy, command, presentationEpoch };
}
