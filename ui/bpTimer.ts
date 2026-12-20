export interface RoomChatLike {
  id?: string | null;
  team?: string | null;
  name?: string | null;
  message?: string | null;
  timestamp?: string | null;
}

export interface RoomChatCursor {
  initialized: boolean;
  lastId: string | null;
  lastCount: number;
}

export function createRoomChatCursor(): RoomChatCursor {
  return { initialized: false, lastId: null, lastCount: 0 };
}

// Track newly appended chat lines by server-assigned UUID so timers keep working
// after chat history reaches its 100-line sliding-window cap.
export function advanceRoomChatCursor(
  cursor: RoomChatCursor,
  lines: readonly RoomChatLike[],
): RoomChatLike[] {
  const lastLine = lines.length ? lines[lines.length - 1] : null;
  const lastId = typeof lastLine?.id === 'string' && lastLine.id ? lastLine.id : null;

  if (!cursor.initialized) {
    cursor.initialized = true;
    cursor.lastId = lastId;
    cursor.lastCount = lines.length;
    return [];
  }

  let added: RoomChatLike[] = [];
  if (cursor.lastId) {
    const idx = lines.findIndex(line => line.id === cursor.lastId);
    if (idx >= 0) {
      added = lines.slice(idx + 1);
    }
  } else if (lines.length > cursor.lastCount) {
    const delta = lines.length - cursor.lastCount;
    // Ignore large historical dumps when attaching to an already-active room.
    if (cursor.lastCount > 0 || delta <= 3) {
      added = lines.slice(cursor.lastCount);
    }
  }

  cursor.lastId = lastId;
  cursor.lastCount = lines.length;
  return added;
}

export interface RoomTimerState {
  durationSeconds: number;
  startedAt: number;
  endsAt: number;
}

export type RoomTimerCommand =
  | { kind: 'start'; durationSeconds: number }
  | { kind: 'clear' };

export const DEFAULT_PICK_TIMER_SECONDS = 120;
const MAX_TIMER_SECONDS = 600;
const EXPIRED_HOLD_MS = 4000;

export interface ActivePickLike {
  entryId: string;
  at?: string | null;
  started?: boolean;
}

export function pickTimerKey(pick: ActivePickLike | null | undefined): string | null {
  if (!pick?.entryId) return null;
  return `${pick.entryId}:${pick.at ?? ''}`;
}

export function buildDefaultPickTimer(pick: ActivePickLike | null | undefined, now: number): RoomTimerState | null {
  if (!pick?.entryId || pick.started) return null;
  const parsed = typeof pick.at === 'string' ? Date.parse(pick.at) : NaN;
  const startedAt = Number.isFinite(parsed) ? Math.min(parsed, now) : now;
  const endsAt = startedAt + DEFAULT_PICK_TIMER_SECONDS * 1000;
  if (now - endsAt >= EXPIRED_HOLD_MS) return null;
  return {
    durationSeconds: DEFAULT_PICK_TIMER_SECONDS,
    startedAt,
    endsAt,
  };
}

const isPlayerMessage = (line: RoomChatLike) => line.team === 'left' || line.team === 'right';

// Parse referee/BanchoBot timer commands from tosu tourney.chat.
// Player chat lines (team 'left' | 'right') are ignored so players cannot spoof timers.
export function parseRoomTimerCommand(line: RoomChatLike | null | undefined): RoomTimerCommand | null {
  if (!line || typeof line.message !== 'string' || isPlayerMessage(line)) return null;
  const text = line.message.trim();
  if (!text) return null;

  if (/^!mp\s+aborttimer\b/i.test(text) || /^!mp\s+abort\b/i.test(text)) {
    return { kind: 'clear' };
  }
  if (line.name === 'BanchoBot' && /^(?:Countdown (?:aborted|finished)|The match has started)/i.test(text)) {
    return { kind: 'clear' };
  }

  if (/^!mp\s+timer\s*$/i.test(text)) {
    return { kind: 'start', durationSeconds: 120 };
  }
  const timerMatch = text.match(/^!mp\s+(?:timer|start)\s+(\d+)\b/i);
  if (timerMatch) {
    const seconds = Number(timerMatch[1]);
    if (seconds === 0) return { kind: 'clear' };
    if (Number.isSafeInteger(seconds) && seconds > 0 && seconds <= MAX_TIMER_SECONDS) {
      return { kind: 'start', durationSeconds: seconds };
    }
  }
  return null;
}

export interface RoomTimerView {
  active: boolean;
  expired: boolean;
  urgent: boolean;
  secondsLeft: number;
  durationSeconds: number;
  progress: number;
  clock: string;
}

export function formatBpTimer(secondsLeft: number): string {
  const clamped = Math.max(0, Math.floor(secondsLeft));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function evaluateRoomTimer(timer: RoomTimerState | null, now: number): RoomTimerView | null {
  if (!timer || timer.durationSeconds <= 0) return null;
  if (now - timer.endsAt >= EXPIRED_HOLD_MS) return null;
  const totalMs = timer.durationSeconds * 1000;
  const remainingMs = Math.max(0, Math.min(totalMs, timer.endsAt - now));
  const secondsLeft = Math.ceil(remainingMs / 1000);
  return {
    active: true,
    expired: remainingMs <= 0,
    urgent: secondsLeft <= 15,
    secondsLeft,
    durationSeconds: timer.durationSeconds,
    progress: Number((remainingMs / totalMs).toFixed(4)),
    clock: formatBpTimer(secondsLeft),
  };
}
