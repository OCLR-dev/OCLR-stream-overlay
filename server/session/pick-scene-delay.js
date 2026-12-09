import { entryOf, seriesComplete } from './model.js';

export const PICK_SCENE_DELAY_MS = 7500;
const DISPLAY_MS = PICK_SCENE_DELAY_MS;

function pickKey(state) {
  const pick = state.activePick;
  if (!pick || pick.started) return null;
  const entry = entryOf(state, pick.entryId);
  if (!entry) return null;
  return JSON.stringify([state.id, pick.entryId, entry.beatmapId, entry.mod, pick.team, pick.at]);
}

const eligible = state =>
  !state.warmup &&
  state.scene === 'mappool' &&
  state.auto.scenes &&
  !state.paused &&
  !seriesComplete(state) &&
  !state.winnerConfirmed;

// One volatile server timer per fresh unstarted activePick. Loading/subscribing
// to an existing snapshot never arms it; callback rechecks inside store queue.
export class PickSceneDelay {
  constructor(onDue) {
    this.onDue = onDue;
    this.pending = null;
  }

  cancel() {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
  }

  matches(token, state) {
    return this.pending === token && eligible(state) && pickKey(state) === token.key;
  }

  retry(token, state) {
    if (!this.matches(token, state)) return;
    token.timer = setTimeout(() => { void this.onDue(token); }, 1000);
    token.timer.unref?.();
  }

  update(before, after, allowNew = true) {
    const key = pickKey(after);
    if (this.pending && (!eligible(after) || this.pending.key !== key)) this.cancel();
    if (!allowNew || !key || !eligible(after) || key === pickKey(before)) return;
    this.cancel();
    const token = { key, timer: null };
    token.timer = setTimeout(() => { void this.onDue(token); }, DISPLAY_MS);
    token.timer.unref?.();
    this.pending = token;
  }

  // The room pushes the picked map after the Pick is recorded. Restart the
  // presentation hold from that push so the picture does not leave Mappool
  // immediately after the map appears.
  observeRoomMap(state, mapId) {
    const token = this.pending;
    const entry = entryOf(state, state.activePick?.entryId);
    if (!token || !eligible(state) || !entry || entry.beatmapId !== mapId) return;
    this.cancel();
    const next = { key: token.key, timer: null };
    next.timer = setTimeout(() => { void this.onDue(next); }, DISPLAY_MS);
    next.timer.unref?.();
    this.pending = next;
  }
}
