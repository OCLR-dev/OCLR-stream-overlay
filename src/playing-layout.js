// Shared by the browser cutouts, LDC score layer, and the local OBS scene follower.

export const slots = ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4'];

/** @param {number} [count]
 * @returns {string[]} */
export function modeSlots(count = 4) {
  const n = Math.max(1, Math.min(4, Number.isSafeInteger(count) ? count : Number.parseInt(String(count), 10) || 4));
  return [
    ...Array.from({ length: n }, (_, index) => `A${index + 1}`),
    ...Array.from({ length: n }, (_, index) => `B${index + 1}`),
  ];
}

/** @param {string} position
 * @param {'4x3' | '16x9'} source
 * @param {number | boolean} [countOrEx] */
export function captureTransform(position, source, countOrEx = 4) {
  const count = typeof countOrEx === 'number'
    ? Math.max(1, Math.min(4, countOrEx))
    : (countOrEx ? 3 : 4);
  const isB = position[0] === 'B';
  const n = Number(position[1]) - 1;
  const is16 = source === '16x9';
  let positionX;
  let positionY;
  let boundsWidth;
  let boundsHeight;

  if (count === 1) {
    boundsWidth = 960;
    boundsHeight = is16 ? 540 : 720;
    positionX = isB ? 960 : 0;
    positionY = is16 ? 176 : 86;
  } else if (count === 2) {
    if (is16) {
      boundsWidth = 608;
      boundsHeight = 342;
      positionX = isB ? 980 : 332;
      positionY = n === 0 ? 98 : 452;
    } else {
      boundsWidth = 480;
      boundsHeight = 360;
      positionX = (isB ? 960 : 0) + (n % 2) * 480;
      positionY = 266;
    }
  } else if (count === 3) {
    // Upright triangle (正三角): top 1 centered + bottom 2, zero shrink (480×360 in 4:3)
    boundsWidth = 480;
    boundsHeight = is16 ? 270 : 360;
    if (n === 0) {
      positionX = isB ? 1200 : 240;
      positionY = is16 ? 140 : 84;
    } else {
      positionX = (isB ? 960 : 0) + (n === 2 ? 480 : 0);
      positionY = is16 ? 482 : 448;
    }
  } else {
    boundsWidth = 480;
    boundsHeight = is16 ? 270 : 360;
    positionX = (isB ? 960 : 0) + (n % 2) * 480;
    positionY = n < 2 ? (is16 ? 140 : 84) : (is16 ? 482 : 448);
  }

  return {
    alignment: 5,
    positionX,
    positionY,
    boundsType: 'OBS_BOUNDS_SCALE_INNER',
    boundsAlignment: 0,
    boundsWidth,
    boundsHeight,
  };
}

/** @param {'4x3' | '16x9'} source
 * @param {number} [count]
 * @returns {Array<{ipcId: number, position: string, team: 'a' | 'b', slot: number, x: number, y: number, w: number, h: number}>} */
export function captureSlotRects(source, count = 4) {
  return modeSlots(count).map((position, ipcId) => {
    const t = captureTransform(position, source, count);
    return {
      ipcId,
      position,
      team: position[0] === 'B' ? 'b' : 'a',
      slot: Number(position[1]),
      x: t.positionX,
      y: t.positionY,
      w: t.boundsWidth,
      h: t.boundsHeight,
    };
  });
}

/** @param {string} mode @param {string | null} exTeam @param {boolean} tiebreaker
 * @returns {{count: number, ex: boolean, format: 'normal' | 'ex' | 'tb'}} */
export function playingLayout(mode, exTeam, tiebreaker) {
  const ex = !tiebreaker && (exTeam === 'a' || exTeam === 'b');
  return { count: Number.parseInt(mode, 10) - Number(ex), ex, format: tiebreaker ? 'tb' : ex ? 'ex' : 'normal' };
}

/** @param {{activePick?: {entryId: string} | null, currentRoundId?: string | null, rounds?: {id: string, entryId: string}[], pool: {id: string, mod: string, beatmapId?: number}[]}} session
 * @param {number | null} [liveBeatmapId] */
export function currentPoolEntry(session, liveBeatmapId = null) {
  const hasLiveMap = Number.isSafeInteger(liveBeatmapId) && liveBeatmapId > 0;
  const picked = session.activePick
    ? session.pool?.find(item => item.id === session.activePick.entryId)
    : undefined;
  if (hasLiveMap) {
    if (picked?.beatmapId === liveBeatmapId) return picked;
    const matches = (session.pool || []).filter(item => item.beatmapId === liveBeatmapId);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return undefined;
  }
  if (picked) return picked;
  if (Array.isArray(session.rounds) && session.currentRoundId) {
    const round = session.rounds.find(item => item.id === session.currentRoundId);
    return round && session.pool?.find(entry => entry.id === round.entryId);
  }
  return undefined;
}
