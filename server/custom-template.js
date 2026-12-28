import { randomUUID } from 'node:crypto';
import { comparePoolSlots, isValidMod, newCustomSession, requireValue, transition } from './session/model.js';

export const CUSTOM_MATCH_CONFIG_FORMAT = 'custom-match-config-v1';
export const CUSTOM_TOURNAMENT_BUNDLE_FORMAT = 'custom-tournament-bundle-v1';
const SIDES = ['a', 'b'];

export function inferModFromLabel(label) {
  if (typeof label !== 'string') return '';
  const clean = label.trim().toUpperCase();
  const keyMod = /^([1-9]\d?K)(?:\d+)?$/.exec(clean);
  if (keyMod) return keyMod[1];
  const letters = /^([A-Z]{2,6})\d*$/.exec(clean);
  return letters ? letters[1] : '';
}

function parseTierValue(raw, hint = '') {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'number') {
    requireValue(Number.isInteger(raw) && raw >= 0 && raw <= 100, `${hint}选手 Tier 无效，请填写 0（队长）或 1–100 的整数`);
    return raw;
  }
  requireValue(typeof raw === 'string', `${hint}选手 Tier 格式无效`);
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^(?:c|cap|captain|队长|0)$/i.test(trimmed)) return 0;
  const match = /^(?:tier|t)?([1-9]\d{0,2})$/i.exec(trimmed);
  const tier = match ? Number(match[1]) : NaN;
  requireValue(Number.isInteger(tier) && tier >= 1 && tier <= 100, `${hint}选手 Tier 无效，请填写 C（队长）或 1–100`);
  return tier;
}

function parsePositiveInt(raw, message) {
  if (typeof raw === 'number') {
    requireValue(Number.isSafeInteger(raw) && raw > 0, message);
    return raw;
  }
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw.trim())) {
    const value = Number(raw.trim());
    requireValue(Number.isSafeInteger(value) && value > 0, message);
    return value;
  }
  requireValue(false, message);
}

function parseRosterLine(line, lineLabel) {
  const clean = line.trim().replaceAll('，', ',');
  const fields = clean.split(',');
  requireValue(fields.length <= 3, `${lineLabel}格式应为“用户名,UID,Tier”，最多三个参数`);
  let rawName = clean;
  let rawId = '';
  if (fields.length > 1) {
    rawName = fields[0].trim();
    rawId = fields[1].trim();
  } else if (/^\d+$/.test(clean)) {
    rawName = '';
    rawId = clean;
  }
  const osuId = rawId ? parsePositiveInt(rawId, `${lineLabel} UID 无效`) : null;
  const tier = parseTierValue(fields[2]?.trim() ?? '', lineLabel);
  const name = rawName || (osuId != null ? String(osuId) : '');
  requireValue(Boolean(name), `${lineLabel}选手姓名无效`);
  return { name, osuId, ...(tier != null ? { tier } : {}) };
}

export function normalizeImportRoster(raw, teamLabel = '') {
  if (typeof raw === 'string') {
    const players = [];
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      players.push(parseRosterLine(lines[i], `${teamLabel}第 ${i + 1} 行`));
    }
    requireValue(players.length <= 20, `${teamLabel}名单最多 20 人`);
    return players;
  }
  requireValue(Array.isArray(raw) && raw.length <= 20, `${teamLabel}名单格式无效（最多 20 人）`);
  return raw.map((item, idx) => {
    const hint = `${teamLabel}第 ${idx + 1} 名选手`;
    if (typeof item === 'string') {
      requireValue(Boolean(item.trim()), `${hint}姓名无效`);
      return parseRosterLine(item, hint);
    }
    requireValue(item && typeof item === 'object' && !Array.isArray(item), `${hint}格式无效`);
    const osuId = item.osuId === undefined || item.osuId === null || item.osuId === ''
      ? null
      : parsePositiveInt(item.osuId, `${hint} UID 无效`);
    const rawName = typeof item.name === 'string' ? item.name.trim() : '';
    const name = rawName || (osuId != null ? String(osuId) : '');
    requireValue(Boolean(name) && name.length <= 80, `${hint}姓名无效`);
    const tier = parseTierValue(item.tier, hint);
    return { name, osuId, ...(tier != null ? { tier } : {}) };
  });
}

export function normalizeImportPool(raw, { idPrefix = '' } = {}) {
  let items = raw;
  if (typeof raw === 'string') {
    items = [];
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const match = /^([A-Za-z0-9]{2,12})\s+(\d+)(?:\s+(.*))?$/.exec(line);
      requireValue(match, `图池第 ${i + 1} 行格式应为“标签 谱面ID 标题”，例如 HD2 123456 标题或 EZ1 123456 标题`);
      const label = match[1].toUpperCase();
      const mod = inferModFromLabel(label);
      requireValue(isValidMod(mod), `图池第 ${i + 1} 行标签无法识别为有效 mod：${label}`);
      items.push({
        label,
        mod,
        beatmapId: Number(match[2]),
        title: (match[3] || '').trim(),
      });
    }
  }
  requireValue(Array.isArray(items) && items.length <= 120, '图池格式无效（最多 120 条）');
  const seenIds = new Set();
  return items.map((entry, idx) => {
    requireValue(entry && typeof entry === 'object' && !Array.isArray(entry), `图池第 ${idx + 1} 条格式无效`);
    const label = typeof entry.label === 'string' && entry.label.trim()
      ? entry.label.trim()
      : (typeof entry.slot === 'string' && entry.slot.trim() ? entry.slot.trim() : '');
    requireValue(Boolean(label) && label.length <= 24, `图池第 ${idx + 1} 条缺少有效标签（例如 HD2、EZ1、HT1）`);
    const inferredMod = inferModFromLabel(label);
    const mod = typeof entry.mod === 'string' && entry.mod.trim()
      ? entry.mod.trim().toUpperCase()
      : inferredMod;
    requireValue(isValidMod(mod), `图池条目 ${label} 的 mod 无效（须为 2–6 位大写字母/数字组合，如 NM/HD/HR/DT/EZ/HT/FL/FM/CA/TB/SV）`);
    const beatmapId = parsePositiveInt(entry.beatmapId, `图池条目 ${label} 的谱面 ID 无效`);
    const hasExplicitId = typeof entry.id === 'string' && Boolean(entry.id.trim());
    let id = hasExplicitId ? entry.id.trim() : (idPrefix ? `${idPrefix}:${label}` : label);
    if (seenIds.has(id) && !hasExplicitId) {
      let suffix = 2;
      while (seenIds.has(`${id}-${suffix}`)) suffix++;
      id = `${id}-${suffix}`;
    }
    requireValue(id.length <= 100 && !seenIds.has(id), `图池条目 ID 重复或过长：${id}`);
    seenIds.add(id);
    const setId = entry.setId === undefined || entry.setId === null || entry.setId === ''
      ? undefined
      : parsePositiveInt(entry.setId, `图池条目 ${label} 的谱面集 ID 无效`);
    for (const field of ['title', 'artist', 'difficulty']) {
      requireValue(entry[field] == null || (typeof entry[field] === 'string' && entry[field].length <= 300), `图池条目 ${label} 的谱面文字过长`);
    }
    return {
      id,
      beatmapId,
      mod,
      label,
      title: entry.title || '',
      artist: entry.artist || '',
      difficulty: entry.difficulty || '',
      ...(setId !== undefined ? { setId } : {}),
    };
  });
}

const RULE_FIELDS = [
  'mode', 'source', 'exEnabled', 'fmEzMultiplier', 'banCount', 'allowSameModBan',
  'logoMode', 'accentColor', 'showStreamChat', 'showVictoryRecap',
];

function extractRuleFields(source, target) {
  for (const field of RULE_FIELDS) {
    if (source[field] !== undefined) target[field] = source[field];
  }
  if (source.bpPreset !== undefined || source.bpRule !== undefined) {
    requireValue(!source.bpPreset || !(typeof source.bpRule === 'string' && source.bpRule.trim()), '预设流程与文字 BP 规则不能同时配置');
    if (source.bpPreset !== undefined) target.bpPreset = source.bpPreset;
    if (source.bpRule !== undefined) target.bpRule = source.bpRule;
  }
}

export function normalizeCustomMatchConfig(template, { requireComplete = false } = {}) {
  requireValue(template && typeof template === 'object' && !Array.isArray(template), '赛事配置文件格式无效');
  requireValue(template.format === CUSTOM_MATCH_CONFIG_FORMAT, `赛事配置文件 format 须为 ${CUSTOM_MATCH_CONFIG_FORMAT}`);

  const config = {};
  const assets = {
    logo: template.logo,
    flagA: undefined,
    flagB: undefined,
  };
  const warnings = [];

  for (const field of ['title', 'stageName', 'bestOf']) {
    if (requireComplete) {
      requireValue(template[field] !== undefined, `缺少必填字段：${field}`);
    }
    if (template[field] !== undefined) config[field] = template[field];
  }

  extractRuleFields(template, config);

  if (requireComplete || template.teams !== undefined) {
    requireValue(template.teams && typeof template.teams === 'object' && !Array.isArray(template.teams), '队伍资料格式无效');
    const teams = {};
    for (const side of SIDES) {
      const sideLabel = side === 'a' ? '左队' : '右队';
      const rawTeam = template.teams[side];
      if (requireComplete) {
        requireValue(rawTeam && typeof rawTeam === 'object' && !Array.isArray(rawTeam), `缺少${sideLabel}资料`);
      }
      if (rawTeam === undefined) continue;
      requireValue(rawTeam && typeof rawTeam === 'object' && !Array.isArray(rawTeam), `${sideLabel}资料格式无效`);
      const entry = {};
      if (rawTeam.id !== undefined) entry.id = rawTeam.id;
      if (requireComplete || rawTeam.name !== undefined) entry.name = rawTeam.name;
      if (rawTeam.roster !== undefined) {
        entry.roster = normalizeImportRoster(rawTeam.roster, `${sideLabel} `);
      } else if (requireComplete) {
        entry.roster = [];
      }
      if (rawTeam.flag !== undefined) {
        if (side === 'a') assets.flagA = rawTeam.flag;
        else assets.flagB = rawTeam.flag;
      }
      teams[side] = entry;
    }
    if (Object.keys(teams).length > 0) config.teams = teams;
  }

  if (requireComplete || template.pool !== undefined) {
    config.pool = normalizeImportPool(template.pool);
  }

  if (template.ldcS2 !== undefined && template.ldcS2 !== null) {
    requireValue(typeof template.ldcS2 === 'object' && !Array.isArray(template.ldcS2), 'ldcS2 配置格式无效');
    config.ldcS2 = structuredClone(template.ldcS2);
  }

  return { config, assets, warnings };
}

function normalizeSingleBundlePool(item, fallbackId, fallbackName) {
  requireValue(item && typeof item === 'object' && !Array.isArray(item), '图池格式无效');
  const name = typeof item.name === 'string' && item.name.trim()
    ? item.name.trim()
    : (typeof item.stageName === 'string' && item.stageName.trim() ? item.stageName.trim() : fallbackName);
  requireValue(name.length <= 120, '图池名称过长');
  const explicitId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
  const id = explicitId || fallbackId;
  requireValue(Boolean(id) && id.length <= 100, `图池 ID 无效或过长：${id}`);
  const rawEntries = item.entries ?? item.maps ?? item.pool;
  requireValue(rawEntries !== undefined, `图池「${name}」缺少 entries / maps 谱面列表`);
  const entries = normalizeImportPool(rawEntries, { idPrefix: id }).toSorted(comparePoolSlots);
  const pool = {
    id,
    name,
    ...(typeof item.stageName === 'string' && item.stageName.trim() ? { stageName: item.stageName.trim().slice(0, 80) } : {}),
    ...(item.bestOf !== undefined ? { bestOf: item.bestOf } : {}),
    entries,
  };
  extractRuleFields(item, pool);
  return { pool, explicitId: Boolean(explicitId) };
}

export function normalizeTournamentBundle(raw, { existing = null, merge = false } = {}) {
  requireValue(raw && typeof raw === 'object' && !Array.isArray(raw), '赛事资料包格式无效');
  requireValue(raw.format === CUSTOM_TOURNAMENT_BUNDLE_FORMAT, `赛事资料包 format 须为 ${CUSTOM_TOURNAMENT_BUNDLE_FORMAT}`);

  const isMerge = Boolean((merge || raw.merge === true) && existing);
  const warnings = [];
  const rawTournament = raw.tournament === undefined ? {} : raw.tournament;
  requireValue(rawTournament && typeof rawTournament === 'object' && !Array.isArray(rawTournament), 'tournament 字段格式无效');

  const tournament = {};
  if (isMerge && existing.tournament) {
    const { logoAssetKey: _a, logoMime: _b, logoUpdatedAt: _c, ...existingTournament } = existing.tournament;
    Object.assign(tournament, structuredClone(existingTournament));
  }
  if (rawTournament.title !== undefined) {
    requireValue(typeof rawTournament.title === 'string' && rawTournament.title.length <= 160, '赛事标题最多 160 字');
    tournament.title = rawTournament.title.trim();
  }
  extractRuleFields(rawTournament, tournament);
  const logoSource = rawTournament.logo !== undefined ? rawTournament.logo : raw.logo;
  if (rawTournament.ldcS2 !== undefined && rawTournament.ldcS2 !== null) {
    requireValue(typeof rawTournament.ldcS2 === 'object' && !Array.isArray(rawTournament.ldcS2), 'tournament.ldcS2 配置格式无效');
    tournament.ldcS2 = structuredClone(rawTournament.ldcS2);
  }

  const rawTeams = raw.teams === undefined ? [] : raw.teams;
  requireValue(Array.isArray(rawTeams) && rawTeams.length <= 256, '队伍列表格式无效（最多 256 支队）');
  const existingTeamById = new Map((existing?.teams || []).map(t => [t.id, t]));
  const teams = isMerge
    ? (existing.teams || []).map(({ flagAssetKey: _a, flagMime: _b, flagUpdatedAt: _c, ...rest }) => structuredClone(rest))
    : [];
  const teamIndexById = new Map(teams.map((t, idx) => [t.id, idx]));
  const incomingTeamIds = new Set();
  const teamFlagSources = new Map();

  for (let i = 0; i < rawTeams.length; i++) {
    const item = rawTeams[i];
    requireValue(item && typeof item === 'object' && !Array.isArray(item), `第 ${i + 1} 支队伍格式无效`);
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    requireValue(Boolean(name) && name.length <= 300, `第 ${i + 1} 支队伍缺少有效队名`);
    const hasExplicitId = typeof item.id === 'string' && Boolean(item.id.trim());
    let id = hasExplicitId ? item.id.trim() : `team-${teams.length + 1}`;
    if (!hasExplicitId) {
      let suffix = 2;
      while (incomingTeamIds.has(id) || teamIndexById.has(id)) {
        id = `team-${teams.length + suffix++}`;
      }
    }
    requireValue(id.length <= 100 && !incomingTeamIds.has(id), `队伍 ID 重复或过长：${id}`);
    incomingTeamIds.add(id);
    const prevTeam = existingTeamById.get(id);
    const roster = item.roster !== undefined
      ? normalizeImportRoster(item.roster, `${name} `)
      : (isMerge && prevTeam ? structuredClone(prevTeam.roster || []) : []);
    const team = { id, name, roster };
    if (isMerge && teamIndexById.has(id)) {
      teams[teamIndexById.get(id)] = team;
    } else {
      teamIndexById.set(id, teams.length);
      teams.push(team);
    }
    if (item.flag !== undefined) teamFlagSources.set(id, item.flag);
  }
  requireValue(teams.length <= 256, '合并后队伍总数超出上限（最多 256 支队）');

  const teamById = new Map();
  const teamByName = new Map();
  for (const team of teams) {
    teamById.set(team.id, team);
    const nameKey = team.name.toLowerCase();
    if (!teamByName.has(nameKey)) teamByName.set(nameKey, team);
  }

  const rawPools = raw.pools === undefined ? [] : raw.pools;
  requireValue(Array.isArray(rawPools) && rawPools.length <= 64, '图池列表格式无效（最多 64 套图池）');
  const pools = isMerge ? (existing.pools || []).map(p => structuredClone(p)) : [];
  const poolIndexById = new Map(pools.map((p, idx) => [p.id, idx]));
  const incomingPoolIds = new Set();

  for (let i = 0; i < rawPools.length; i++) {
    const item = rawPools[i];
    let fallbackId = `pool-${pools.length + 1}`;
    let suffix = 2;
    while (incomingPoolIds.has(fallbackId) || poolIndexById.has(fallbackId)) {
      fallbackId = `pool-${pools.length + suffix++}`;
    }
    const { pool } = normalizeSingleBundlePool(item, fallbackId, `图池 ${pools.length + 1}`);
    requireValue(!incomingPoolIds.has(pool.id), `图池 ID 重复：${pool.id}`);
    incomingPoolIds.add(pool.id);
    if (isMerge && poolIndexById.has(pool.id)) {
      pools[poolIndexById.get(pool.id)] = pool;
    } else {
      poolIndexById.set(pool.id, pools.length);
      pools.push(pool);
    }
  }
  requireValue(pools.length <= 64, '合并后图池总数超出上限（最多 64 套图池）');

  const poolById = new Map();
  const poolByName = new Map();
  for (const pool of pools) {
    poolById.set(pool.id, pool);
    const nameKey = pool.name.toLowerCase();
    if (!poolByName.has(nameKey)) poolByName.set(nameKey, pool);
  }

  const resolveTeamRef = ref => {
    if (typeof ref !== 'string' || !ref.trim()) return null;
    const key = ref.trim();
    return teamById.get(key) || teamByName.get(key.toLowerCase()) || null;
  };
  const resolvePoolRef = ref => {
    if (typeof ref !== 'string' || !ref.trim()) return null;
    const key = ref.trim();
    return poolById.get(key) || poolByName.get(key.toLowerCase()) || null;
  };

  const rawMatches = raw.matches === undefined ? [] : raw.matches;
  requireValue(Array.isArray(rawMatches) && rawMatches.length <= 512, '赛程列表格式无效（最多 512 场）');
  const matches = isMerge ? (existing.matches || []).map(m => structuredClone(m)) : [];
  const matchIndexById = new Map(matches.map((m, idx) => [m.id, idx]));
  const incomingMatchIds = new Set();

  for (let i = 0; i < rawMatches.length; i++) {
    const item = rawMatches[i];
    requireValue(item && typeof item === 'object' && !Array.isArray(item), `第 ${i + 1} 场赛程格式无效`);
    const hasExplicitId = typeof item.id === 'string' && Boolean(item.id.trim());
    let id = hasExplicitId ? item.id.trim() : `match-${matches.length + 1}`;
    if (!hasExplicitId) {
      let suffix = 2;
      while (incomingMatchIds.has(id) || matchIndexById.has(id)) {
        id = `match-${matches.length + suffix++}`;
      }
    }
    requireValue(id.length <= 100 && !incomingMatchIds.has(id), `场次 ID 重复或过长：${id}`);
    incomingMatchIds.add(id);

    const refA = item.teamA ?? item.leftTeamId ?? item.home;
    const refB = item.teamB ?? item.rightTeamId ?? item.away;
    const refPool = item.poolId ?? item.pool;
    const teamA = resolveTeamRef(refA);
    const teamB = resolveTeamRef(refB);
    const pool = resolvePoolRef(refPool);
    if (refA && !teamA) warnings.push(`场次「${item.label || id}」未在队伍库中找到左队：${refA}`);
    if (refB && !teamB) warnings.push(`场次「${item.label || id}」未在队伍库中找到右队：${refB}`);
    if (refPool && !pool) warnings.push(`场次「${item.label || id}」未在图池库中找到图池：${refPool}`);

    const stageName = typeof item.stageName === 'string' && item.stageName.trim()
      ? item.stageName.trim().slice(0, 80)
      : (pool?.stageName || '');
    const defaultLabel = teamA && teamB
      ? `${teamA.name} vs ${teamB.name}`
      : (stageName || `Match ${matches.length + 1}`);
    const label = typeof item.label === 'string' && item.label.trim()
      ? item.label.trim().slice(0, 120)
      : defaultLabel;

    const match = {
      id,
      label,
      ...(stageName ? { stageName } : {}),
      ...(item.bestOf !== undefined ? { bestOf: item.bestOf } : {}),
      poolId: pool?.id || null,
      teamAId: teamA?.id || null,
      teamBId: teamB?.id || null,
    };
    extractRuleFields(item, match);
    if (isMerge && matchIndexById.has(id)) {
      matches[matchIndexById.get(id)] = match;
    } else {
      matchIndexById.set(id, matches.length);
      matches.push(match);
    }
  }
  requireValue(matches.length <= 512, '合并后赛程总数超出上限（最多 512 场）');

  requireValue(teams.length > 0 || pools.length > 0 || matches.length > 0 || Object.keys(tournament).length > 0, '赛事资料包为空');

  return {
    merged: isMerge,
    bundle: { tournament, teams, pools, matches },
    logoSource,
    teamFlagSources,
    warnings,
  };
}

export function sampleTournamentBundle() {
  return {
    format: CUSTOM_TOURNAMENT_BUNDLE_FORMAT,
    tournament: {
      title: '示例社区杯 2026',
      mode: '4v4',
      source: '4x3',
      banCount: 2,
      allowSameModBan: true,
      fmEzMultiplier: 1,
      exEnabled: false,
      logoMode: 'text',
      accentColor: '#d9483b',
      showStreamChat: false,
      showVictoryRecap: false,
      bpPreset: 'single-ban-alternate',
    },
    teams: [
      {
        id: 'red-hawks',
        name: 'Red Hawks',
        flag: '',
        roster: [
          { name: 'Alice', osuId: 100001, tier: 'C' },
          { name: 'Bob', osuId: 100002, tier: 'T1' },
          { name: 'Carol', osuId: 100003, tier: 'T2' },
          { name: 'Dave', osuId: 100004, tier: 'T3' },
        ],
      },
      {
        id: 'blue-waves',
        name: 'Blue Waves',
        flag: '',
        roster: [
          'Eve,200001,C',
          'Frank,200002,T1',
          'Grace,200003,T2',
          'Heidi,200004,T3',
        ],
      },
    ],
    pools: [
      {
        id: 'ro16',
        name: 'RO16 图池',
        stageName: 'Round of 16',
        bestOf: 9,
        entries: [
          { label: 'NM1', beatmapId: 804164, title: '示例 NM1' },
          { label: 'HD1', beatmapId: 3279104, title: '示例 HD1' },
          { label: 'HR1', beatmapId: 719594, title: '示例 HR1' },
          { label: 'DT1', beatmapId: 1624401, title: '示例 DT1' },
          { label: 'EZ1', beatmapId: 209276, title: '示例 EZ1（支持自定义 Mod 槽位）' },
          { label: 'HT1', beatmapId: 269773, title: '示例 HT1' },
          { label: 'FL1', beatmapId: 2044547, title: '示例 FL1' },
          { label: 'FM1', beatmapId: 741853, title: '示例 FM1' },
          { label: 'TB1', beatmapId: 2452465, title: '示例 TB1' },
        ],
      },
    ],
    matches: [
      {
        id: 'm1',
        label: 'Match 1 · 20:00',
        stageName: 'Round of 16',
        bestOf: 9,
        poolId: 'ro16',
        teamA: 'Red Hawks',
        teamB: 'Blue Waves',
      },
    ],
  };
}

export function exportCustomMatchConfig(state, { logo = null, flagA = null, flagB = null } = {}) {
  requireValue(state?.match?.custom, '仅支持导出自定义赛事配置');
  const m = state.match;
  const exportTeam = (side, flag) => {
    const team = m.teams[side];
    return {
      ...(team.id ? { id: team.id } : {}),
      name: team.name,
      ...(flag ? { flag } : {}),
      roster: (team.roster || []).map(player => ({
        name: player.name,
        osuId: player.osuId ?? null,
        ...(player.tier != null ? { tier: player.tier } : {}),
      })),
    };
  };
  return {
    format: CUSTOM_MATCH_CONFIG_FORMAT,
    title: m.title,
    stageName: m.stageName ?? '',
    bestOf: m.bestOf ?? null,
    mode: m.mode,
    source: m.source,
    banCount: m.banCount ?? 2,
    allowSameModBan: m.allowSameModBan ?? true,
    fmEzMultiplier: m.fmEzMultiplier ?? 1,
    exEnabled: m.exEnabled === true,
    logoMode: m.logoMode || (m.logoUpdatedAt ? 'image' : 'text'),
    ...(logo ? { logo } : {}),
    accentColor: m.accentColor || '#d9483b',
    showStreamChat: m.showStreamChat === true,
    showVictoryRecap: m.showVictoryRecap === true,
    teams: {
      a: exportTeam('a', flagA),
      b: exportTeam('b', flagB),
    },
    pool: (state.pool || []).toSorted(comparePoolSlots).map(entry => ({
      id: entry.id,
      mod: entry.mod,
      label: entry.label,
      beatmapId: entry.beatmapId,
      ...(entry.setId ? { setId: entry.setId } : {}),
      title: entry.title || '',
      artist: entry.artist || '',
      difficulty: entry.difficulty || '',
    })),
    bpPreset: m.bpPreset ?? null,
    bpRule: m.bpRule ?? '',
    ...(m.ldcS2 ? { ldcS2: structuredClone(m.ldcS2) } : {}),
  };
}

// Configuration only: never import scores, runs, actual room names or tosu intent
// from a remote match, a previous rehearsal or a different computer.
export function sessionFromTemplate(template) {
  const { config } = normalizeCustomMatchConfig(template, { requireComplete: true });
  let s = newCustomSession();
  s = transition(s, {
    id: randomUUID(),
    version: s.version,
    type: 'import-custom-config',
    payload: { config },
  });
  s.match.provenance = 'manual';
  s.version = 0;
  s.history = [];
  s.undo = [];
  s.commandIds = [];
  return s;
}
