export type RosterInputPlayer = { name: string | null; osuId: number | null; tier?: number };

const MAX_ROSTER = 20;
const UNKNOWN_NAME = '未知';

function parseTier(value: string, line: number): number | undefined {
  if (!value) return undefined;
  if (/^(?:c|cap|captain|队长|0)$/i.test(value)) return 0;
  const match = /^(?:tier|t)?([1-9]\d{0,2})$/i.exec(value);
  const tier = match ? Number(match[1]) : NaN;
  if (!Number.isInteger(tier) || tier > 100) throw new Error(`第 ${line} 行 Tier 无效，请填写 C（队长）或 1–100（可加 T / tier 前缀），未知请留空`);
  return tier;
}

// One player per line: "username,uid,tier"; UID and tier are optional. A bare
// number is a UID and becomes the display name; both missing stays unknown.
export function parseRosterInput(text: string): RosterInputPlayer[] {
  const players: RosterInputPlayer[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = (lines[index] ?? '').trim().replaceAll('，', ',');
    if (!line) continue;
    const fields = line.split(',');
    if (fields.length > 3) throw new Error(`第 ${index + 1} 行格式应为“用户名,UID,Tier”，最多三个参数`);
    let rawName = line;
    let rawId = '';
    if (fields.length > 1) {
      rawName = fields[0]!.trim();
      rawId = fields[1]!.trim();
    } else if (/^\d+$/.test(line)) {
      rawName = '';
      rawId = line;
    }
    let osuId: number | null = null;
    if (rawId) {
      const value = Number(rawId);
      if (!/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(value)) throw new Error(`第 ${index + 1} 行 UID 无效`);
      osuId = value;
    }
    const tier = parseTier(fields[2]?.trim() ?? '', index + 1);
    players.push({ name: rawName || (osuId != null ? String(osuId) : UNKNOWN_NAME), osuId, ...(tier != null ? { tier } : {}) });
    if (players.length > MAX_ROSTER) throw new Error(`名单最多 ${MAX_ROSTER} 人`);
  }
  return players;
}

export function formatRosterInput(players: readonly RosterInputPlayer[]): string {
  return players.map(player => {
    const name = player.name?.trim() || (player.osuId != null ? String(player.osuId) : UNKNOWN_NAME);
    if (player.tier != null && Number.isInteger(player.tier) && player.tier >= 0 && player.tier <= 100) {
      const rawName = player.osuId != null && name === String(player.osuId) ? '' : name;
      return `${rawName},${player.osuId ?? ''},${player.tier === 0 ? 'C' : player.tier}`;
    }
    return player.osuId != null && name !== String(player.osuId) ? `${name},${player.osuId}` : name;
  }).join('\n');
}
