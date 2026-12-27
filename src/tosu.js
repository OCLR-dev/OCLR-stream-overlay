const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const text = value => typeof value === 'string' ? value : null;
const bool = value => typeof value === 'boolean' ? value : null;

// Missing telemetry is not an instruction to erase observed chat history.
// Keep only displayable scalar fields; a malformed message must not break the
// overlay's shared computed view (or supply arbitrary object-shaped values).
export function normalizeRoomChat(value) {
  if (!Array.isArray(value)) return null;
  return value.filter(line => line && typeof line === 'object' && !Array.isArray(line) &&
    (typeof line.name === 'string' || typeof line.message === 'string')).map(line =>
    Object.fromEntries(['name', 'message', 'team', 'timestamp']
      .filter(key => typeof line[key] === 'string').map(key => [key, line[key]])));
}

// The connected tosu instance owns room sides; operators do not retype names.
export function tosuRoomTeams(frame) {
  const room = frame?.tourney;
  const names = room?.teams;
  return room && [0, 1, 2, 3, 4].includes(room.ipcState) &&
    typeof names?.left === 'string' && names.left.trim() &&
    typeof names?.right === 'string' && names.right.trim()
    ? { left: names.left, right: names.right } : null;
}

// tosu v2 reports state 22 for the tournament manager, even before a
// room or spectators are present. Ordinary Stable may send empty IPC fields.
export function hasTourneyClient(frame) {
  return frame?.state?.number === 22 || frame?.state?.name?.toLowerCase() === 'tourney' ||
    Object.values(frame?.tourney?.teams || {}).some(name => typeof name === 'string' && name.trim()) ||
    !!frame?.tourney?.players?.some(player => player.osuId > 0 || player.name?.trim());
}

function playbackRate(mods) {
  if (!mods || typeof mods !== 'object') return null;
  if (mods.rate !== undefined) return number(mods.rate) > 0 ? mods.rate : null;
  // Older tosu versions omit rate. Decode actual client mods, never the pool tag.
  if (Number.isSafeInteger(mods.number) && mods.number >= 0) {
    const fast = !!(mods.number & (64 | 512)); const slow = !!(mods.number & 256);
    return fast && slow ? null : fast ? 1.5 : slow ? .75 : 1;
  }
  if (typeof mods.name !== 'string') return null;
  const name = mods.name.toUpperCase().replace(/[\s+]/g, '');
  const fast = /DT|NC/.test(name); const slow = /HT|DC/.test(name);
  if (fast || slow) return fast && slow ? null : fast ? 1.5 : .75;
  return /^(?:NM|NF|EZ|HD|HR|SD|PF|FL|SO|V2|RX|AP|AT|TD)*$/.test(name) ? 1 : null;
}

function statsSnapshot(stats, mods) {
  if (!stats || typeof stats !== 'object') return null;
  const pair = value => ({ original: number(value?.original), converted: number(value?.converted) });
  return {
    ...stats,
    clockRate: playbackRate(mods),
    stars: { ...stats.stars, live: number(stats.stars?.live), total: number(stats.stars?.total) },
    cs: pair(stats.cs), ar: pair(stats.ar), od: pair(stats.od), hp: pair(stats.hp),
    bpm: { realtime: number(stats.bpm?.realtime), common: number(stats.bpm?.common),
      min: number(stats.bpm?.min), max: number(stats.bpm?.max) },
  };
}

function playSnapshot(play) {
  if (!play) return null;
  return {
    name: text(play.playerName), score: number(play.score), accuracy: number(play.accuracy),
    combo: number(play.combo?.current), maxCombo: number(play.combo?.max ?? play.maxCombo),
    misses: number(play.hits?.['0']), mods: text(play.mods?.name),
    pp: number(play.pp?.current), unstableRate: number(play.unstableRate),
  };
}

function standardJudgements(hits) {
  const counts = ['0', '50', '100', '300'].map(key => hits?.[key]);
  return counts.every(value => Number.isSafeInteger(value) && value >= 0)
    ? counts.reduce((sum, value) => sum + value, 0) : null;
}

export function normalizeTosuV2(raw) {
  if (!raw || typeof raw !== 'object' || !raw.state || !raw.beatmap || raw.error) throw new Error('INVALID_TOSU_FRAME');
  const tourney = raw.tourney;
  const map = raw.beatmap;
  const result = raw.resultsScreen;
  const scoreId = Number.isSafeInteger(result?.scoreId) && result.scoreId > 0 ? result.scoreId : null;
  const resultTime = typeof result?.createdAt === 'string' ? number(Date.parse(result.createdAt)) : null;
  const resultIdentity = raw.state.number === 7 && (scoreId || resultTime > 0)
    ? JSON.stringify([scoreId, resultTime, number(result.score)]) : null;
  return {
    state: { number: number(raw.state.number), name: text(raw.state.name) },
    beatmap: {
      id: number(map.id), setId: number(map.set), checksum: text(map.checksum),
      artist: text(map.artist), title: text(map.title), difficulty: text(map.version), mapper: text(map.mapper),
      time: { current: number(map.time?.live), firstObject: number(map.time?.firstObject), lastObject: number(map.time?.lastObject) },
      stats: statsSnapshot(map.stats, raw.play?.mods),
    },
    play: playSnapshot(raw.play),
    resultsScreen: playSnapshot(result),
    ...(resultIdentity && { resultIdentity }),
    tourney: tourney ? {
      ipcState: number(tourney.ipcState), bestOf: number(tourney.bestOF),
      scoreVisible: bool(tourney.scoreVisible), starsVisible: bool(tourney.starsVisible),
      teams: { left: text(tourney.team?.left), right: text(tourney.team?.right) },
      points: { left: number(tourney.points?.left), right: number(tourney.points?.right) },
      totalScore: { left: number(tourney.totalScore?.left), right: number(tourney.totalScore?.right) },
      chat: normalizeRoomChat(tourney.chat),
      players: Array.isArray(tourney.clients) ? tourney.clients.map(client => ({
        ipcId: Number.isSafeInteger(client.ipcId) && client.ipcId >= 0 ? client.ipcId : null,
        side: ['left', 'right'].includes(client.team) ? client.team : null,
        osuId: number(client.user?.id), name: text(client.user?.name),
        score: number(client.play?.score), accuracy: number(client.play?.accuracy),
        combo: number(client.play?.combo?.current), maxCombo: number(client.play?.combo?.max),
        misses: number(client.play?.hits?.['0']), mods: text(client.play?.mods?.name),
        judgements: standardJudgements(client.play?.hits),
        ...(number(client.play?.unmoddedScore) !== null ? { unmoddedScore: number(client.play?.unmoddedScore) } : {}),
      })) : [],
    } : null,
  };
}

export class TosuClient {
  constructor({ url, onFrame, onStatus, onFolders, WebSocketImpl = globalThis.WebSocket, staleMs = 5000, reconnectMs = 1000, normalize = normalizeTosuV2 }) {
    Object.assign(this, { url, onFrame, onStatus, onFolders, WebSocketImpl, staleMs, reconnectMs, normalize });
    this.running = false;
    this.socket = null;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  connect() {
    if (!this.running) return;
    if (!this.url) { this.onStatus('idle'); return; }
    this.onStatus('connecting');
    let socket;
    try { socket = new this.WebSocketImpl(this.url); }
    catch { this.retry(); return; }
    this.socket = socket;
    const active = () => this.running && this.socket === socket;
    socket.onopen = () => { if (active()) this.watchForStale(); };
    socket.onmessage = event => {
      if (!active()) return;
      let frame, raw;
      try {
        raw = JSON.parse(event.data);
        frame = this.normalize(raw);
      } catch { this.onStatus('invalid-data'); return; }
      // Local filesystem paths never enter normalized snapshots or SSE.
      if (raw.client === 'stable' && raw.folders) this.onFolders?.(this.url, raw.folders);
      this.watchForStale();
      this.onStatus('live');
      this.onFrame(frame);
    };
    socket.onerror = () => {
      if (!active()) return;
      // Closing a failed CONNECTING socket can synchronously dispatch another
      // error in Node's WebSocket. Retire its callbacks before closing it.
      this.releaseSocket(socket);
      this.onStatus('error');
      this.retry(false);
    };
    socket.onclose = () => {
      if (!active()) return;
      this.releaseSocket(socket, false);
      this.retry();
    };
    this.watchForStale();
  }

  setUrl(url) {
    if (url === this.url) return;
    const replacing = Boolean(this.url);
    this.url = url;
    this.resetConnection();
    if (this.running) {
      if (replacing) this.onStatus('disconnected');
      this.connect();
    }
  }

  watchForStale() {
    clearTimeout(this.staleTimer);
    this.staleTimer = setTimeout(() => {
      if (!this.running) return;
      this.onStatus('stale');
      // Re-open silent/stuck connections, including a stalled initial handshake.
      this.releaseSocket();
      this.retry(false);
    }, this.staleMs);
  }

  retry(report = true) {
    clearTimeout(this.staleTimer);
    clearTimeout(this.retryTimer);
    if (report) this.onStatus('disconnected');
    if (this.running) this.retryTimer = setTimeout(() => this.connect(), this.reconnectMs);
  }

  releaseSocket(socket = this.socket, close = true) {
    if (!socket) return;
    if (this.socket === socket) this.socket = null;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    if (close) {
      try { socket.close(); } catch { /* Already failed/closing; retry owns recovery. */ }
    }
  }

  resetConnection() {
    clearTimeout(this.staleTimer);
    clearTimeout(this.retryTimer);
    this.releaseSocket();
  }

  stop() {
    this.running = false;
    this.resetConnection();
    this.onStatus('stopped');
  }
}
