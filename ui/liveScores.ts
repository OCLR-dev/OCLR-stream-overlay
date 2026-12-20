import type { Envelope, PoolEntry, Session } from './session';

export function playingPickTeam(session: Session | null | undefined, map: PoolEntry | null) {
  if (!session || session.warmup || !map || map.mod === 'TB') return null;
  if (session.activePick?.entryId === map.id) return session.activePick.team;
  for (let i = (session.mapResults || []).length - 1; i >= 0; i--) {
    const result = session.mapResults[i]!;
    if (result.entryId === map.id) return result.pickedBy;
  }
  const picked = session.picks?.[map.id];
  return picked ? picked.team : null;
}

function liveTosuData(envelope: Envelope | null | undefined, connection: string | undefined) {
  const source = envelope?.live.tosu;
  return connection === 'synced' && source?.status === 'live' ? source.data : null;
}

export function liveRoom(envelope: Envelope | null | undefined, connection: string | undefined) {
  const room = liveTosuData(envelope, connection)?.tourney;
  return room &&
    room.ipcState !== null && [0, 1, 2, 3, 4].includes(room.ipcState) && room.teams.left?.trim() && room.teams.right?.trim() ? room : null;
}

export function liveRoomChat(envelope: Envelope | null | undefined, connection: string | undefined) {
  const chat = envelope?.live.chat;
  // Chat is observed history, not live telemetry. A connection interruption
  // must not erase it. Never display another match's cached history.
  if (chat) return chat.sessionId === envelope?.session.id ? chat.lines : [];
  // Compatibility with older services that do not publish history separately.
  return liveTosuData(envelope, connection)?.tourney?.chat || [];
}

// Both Playing and Ranking display the room's current totals. Showing scores
// does not establish a run or provide eligibility for automatic result recording.
export function liveTeamScores(envelope: Envelope | null | undefined, connection: string | undefined) {
  const room = liveRoom(envelope, connection);
  if (!room || (room.ipcState !== 3 && room.ipcState !== 4)) return null;
  return room.competitionScore?.totalScore ?? room.totalScore;
}

function validBeatmapId(id: number | null | undefined): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
}

export function resultTeamScores(envelope: Envelope | null | undefined, connection: string | undefined) {
  const session = envelope?.session;
  const activeEntry = session && !session.warmup && session.activePick
    ? session.pool.find(e => e.id === session.activePick!.entryId) ?? null
    : null;
  const rawMapId = envelope?.live.tosu.data?.beatmap.id;
  // A recorded result stays available independently of telemetry when no new
  // active pick is in progress, provided it matches the current beatmap.
  if (session && !session.warmup && !session.activePick) {
    const targetMapId = validBeatmapId(rawMapId) ? rawMapId : null;
    for (let i = (session.mapResults || []).length - 1; i >= 0; i--) {
      const result = session.mapResults[i]!;
      if (targetMapId !== null && result.beatmapId !== targetMapId) continue;
      if (result.finalScore) return { left: result.finalScore.a, right: result.finalScore.b };
      break;
    }
  }
  const room = liveRoom(envelope, connection);
  const map = liveBeatmap(envelope, connection);
  if (room?.ipcState !== 4 || !map) return null;
  if (activeEntry && activeEntry.beatmapId !== map.id) return null;
  return room.competitionScore?.totalScore ?? room.totalScore;
}

function matchingPoolEntry(pool: PoolEntry[], id: number, recordedMap: PoolEntry | null) {
  if (recordedMap?.beatmapId === id) return recordedMap;
  const matches = pool.filter(entry => entry.beatmapId === id);
  return matches.length === 1 ? matches[0] : null;
}

export function consoleNowPlaying(envelope: Envelope | null | undefined, connection: string | undefined, recordedMap: PoolEntry | null = null) {
  const map = liveTosuData(envelope, connection)?.beatmap;
  if (!envelope || !map) return null;
  const id = validBeatmapId(map.id) ? map.id : null;
  const entry = id === null ? null : matchingPoolEntry(envelope.session.pool, id, recordedMap);
  const title = map.title?.trim() || entry?.title?.trim() || (id ? `谱面 ${id}` : '');
  const difficulty = map.difficulty?.trim() || entry?.difficulty?.trim() || '';
  if (!title && !difficulty) return null;
  return { title: title || '曲名未知', difficulty, slot: entry?.label || null };
}

export function livePlayingMap(envelope: Envelope | null | undefined, connection: string | undefined, recordedMap: PoolEntry | null = null): PoolEntry | null {
  const map = liveBeatmap(envelope, connection);
  if (!map) return null;
  const entry = matchingPoolEntry(envelope!.session.pool, map.id, recordedMap);
  if (entry) {
    // Pool imports may contain only a title. Fill display text from the same
    // fresh beatmap without mutating the pool or its known mod/slot.
    const text = (saved: string, live: string | null | undefined) => saved?.trim() ? saved : live?.trim() || '';
    return {
      ...entry,
      title: text(entry.title, map.title),
      artist: text(entry.artist, map.artist),
      difficulty: text(entry.difficulty, map.difficulty),
    };
  }
  // Display the current tosu beatmap independently of room binding and scores.
  // Missing or ambiguous pool slots must not invent a mod/label or write BP.
  return {
    id: `room-map-${map.id}`,
    beatmapId: map.id,
    mod: '',
    label: '—',
    title: map.title || `谱面 ${map.id}`,
    artist: map.artist || '',
    difficulty: map.difficulty || '',
  };
}

export function liveBeatmap(envelope: Envelope | null | undefined, connection: string | undefined) {
  const data = liveTosuData(envelope, connection);
  const map = data?.beatmap;
  if (!map || !validBeatmapId(map.id)) return null;
  return { ...map, id: map.id };
}

const RECEIVED_SCORE = /^\d[\d']*$/;
export function shouldShowRoomTotals(
  displayedScene: string,
  fixedExScores: boolean,
  showPlayingScores: boolean,
  scoreA: string,
  scoreB: string,
) {
  return displayedScene === 'playing' &&
    (fixedExScores && showPlayingScores || RECEIVED_SCORE.test(scoreA) && RECEIVED_SCORE.test(scoreB));
}
