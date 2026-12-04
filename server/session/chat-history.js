import { randomUUID } from 'node:crypto';
import { normalizeRoomChat } from '../../src/tosu.js';

const signature = line => JSON.stringify([line.timestamp ?? '', line.name ?? '', line.message ?? '']);
const keys = lines => lines.map(signature);

function overlap(previous, incoming) {
  for (let count = Math.min(previous.length, incoming.length); count > 0; count--) {
    if (previous.slice(-count).every((key, index) => key === incoming[index])) return count;
  }
  return 0;
}

function contains(previous, incoming) {
  return previous.some((_, start) => incoming.length <= previous.length - start &&
    incoming.every((key, index) => key === previous[start + index]));
}

// Presentation memory only. It never feeds live scores, roster observation,
// automation or persistence. All writes happen inside the session queue.
export class MatchChatHistory {
  constructor(sessionId) {
    this.value = { sessionId, generation: 0, lines: [] };
    this.roomKey = null;
    this.lastSource = [];
    this.fenced = false;
    this.gap = true;
  }

  reset(sessionId) {
    // The same tosu instance can keep reporting the previous match's history.
    // Establish a fence, and accept only messages observed after this boundary.
    this.fenced = this.lastSource.length > 0;
    this.value = { sessionId, generation: this.value.generation + 1, lines: [] };
    this.gap = true;
    return this.value;
  }

  interrupt() { this.gap = true; }

  observe(frame) {
    const room = frame?.tourney;
    const names = [room?.teams?.left, room?.teams?.right];
    const roomKey = names.every(name => typeof name === 'string' && name.trim())
      ? JSON.stringify(names.map(name => name.trim())) : null;
    // Blank IPC/name fields occur during reloads. Only positive identity
    // evidence clears another room's history; a transient absence never does.
    if (roomKey && this.roomKey && roomKey !== this.roomKey) {
      this.value = { ...this.value, generation: this.value.generation + 1, lines: [] };
      // A room rename can precede replacement of its chat field. Never let
      // changed team labels bypass an explicit new-match source fence.
      if (!this.fenced) this.lastSource = [];
      this.gap = true;
    }
    if (roomKey) this.roomKey = roomKey;
    const incoming = normalizeRoomChat(room?.chat)?.slice(-100);
    // There is no explicit clear-history event in tosu. An empty observation,
    // absent field or broken chat item is not evidence that old messages vanished.
    if (!incoming?.length) { this.gap = true; return this.value; }
    const incomingKeys = keys(incoming);
    const sourceSubset = contains(this.lastSource, incomingKeys);
    let added = incoming;
    if (this.fenced) {
      if (sourceSubset) return this.value;
      const count = overlap(this.lastSource, incomingKeys);
      // A changed/disjoint source after a match reset is a silent baseline,
      // not proof that every old line belongs to the new match.
      added = count ? incoming.slice(count) : [];
    }
    // A delayed shorter frame must not weaken a future new-match fence.
    if (!sourceSubset) this.lastSource = incomingKeys;
    if (!added.length) return this.value;
    const previous = keys(this.value.lines);
    const next = keys(added);
    const count = overlap(previous, next);
    // A subset of the latest source is stale even if its repeated first line
    // matches our tail. A shorter advancing window may legitimately repeat
    // older cached content, so cache containment alone only gates disjoint frames.
    if (!this.fenced && (sourceSubset || (!count && contains(previous, next)))) { this.gap = false; return this.value; }
    const baseline = !previous.length || (!this.fenced && !count);
    // Identity belongs to the retained message, not its content or current
    // window position. Only newly accepted lines receive IDs; overlap keeps its IDs.
    const tail = (this.fenced || !count ? added : added.slice(count))
      .map(line => ({ ...line, id: randomUUID() }));
    const lines = [...(this.fenced || count ? this.value.lines : []), ...tail].slice(-100);
    if (keys(lines).join('\u0000') !== previous.join('\u0000')) {
      this.value = { ...this.value, generation: this.value.generation + (this.gap || baseline ? 1 : 0), lines };
    }
    this.gap = false;
    return this.value;
  }
}
