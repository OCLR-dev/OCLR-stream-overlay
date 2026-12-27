// Ledeau Cup S2 V3.1 scoring, static HTML/JSON parameter parsing, UID binding analysis,
// and live 4v4 room evaluation. Pure functions; no personal rosters bundled in source.

export const LDC_S2_VERSION = 'ldc-s2-v3.1';
export const LDC_S2_RULE = 'ldc-s2-v3.1';

export const LDC_TIERS = Object.freeze({
  1: Object.freeze({ tier: 1, base: 700000, tierSoftline: 875000, hardCap: 1137500 }),
  2: Object.freeze({ tier: 2, base: 550000, tierSoftline: 687500, hardCap: 893750 }),
  3: Object.freeze({ tier: 3, base: 400000, tierSoftline: 500000, hardCap: 650000 }),
  4: Object.freeze({ tier: 4, base: 250000, tierSoftline: 312500, hardCap: 406250 }),
});

export const LDC_ROUNDS = Object.freeze([
  Object.freeze({ id: 'r1', label: 'Round 1', star: '6.4', columnIndex: 0 }),
  Object.freeze({ id: 'r2', label: 'Round 2', star: '6.6', columnIndex: 1 }),
  Object.freeze({ id: 'finals', label: 'Finals', star: '6.8', columnIndex: 2 }),
  Object.freeze({ id: 'gf', label: 'Grand Finals', star: '7.0', columnIndex: 3 }),
]);

export const LDC_ROUND_BY_ID = Object.freeze(Object.fromEntries(LDC_ROUNDS.map(r => [r.id, r])));

export const EXPECTED_V31_COUNTS = Object.freeze({ 1: 24, 2: 24, 3: 24, 4: 25, total: 97 });

export const LDC_AUTO_AWARD_MIN_MARGIN = 1000;

export const LDC_MASK_ALIGNS = Object.freeze(['top-center', 'top-right']);

// Centralized score mask defaults (px within a 480x360 4:3 game capture; 16:9 scales height proportionally).
// Calibrated to assets/tourney-skin/User (ScoreAlignCentre: 1): 8-digit score is 172px wide (x=154..326), y=13..41; ACC starts at y=49.
export const DEFAULT_LDC_MASK = Object.freeze({
  align: 'top-center',
  width: 188,
  height: 44,
  offsetX: 0,
  offsetY: 0,
  opacity: 100,
});

const SIDES = ['left', 'right'];
const DECIMAL_RE = /^\d+(?:\.\d+)?$/;
// ScoreV2 scoring mod multipliers as exact integer percentages; combinations multiply (e.g. HDHR = 1.06 * 1.10 = 1.166).
const MOD_PERCENT = new Map([['HD', 106], ['HR', 110], ['DT', 120], ['NC', 120]]);

const roundRatioHalfUp = (value, num, den) => {
  const n = BigInt(value) * BigInt(num);
  const d = BigInt(den);
  return Number((n * 2n + d) / (d * 2n));
};

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Parse a non-negative decimal number or decimal string into an exact BigInt rational { num, den }.
 * Preserves full arbitrary decimal precision without intermediate IEEE-754 rounding.
 */
export function parseDecimalRational(value, label = '数值') {
  let raw;
  if (typeof value === 'bigint') {
    if (value < 0n) throw new Error(`${label}不能为负数`);
    return { num: value, den: 1n, text: value.toString() };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw new Error(`${label}无效`);
    raw = String(value);
    if (/[eE]/.test(raw)) {
      throw new Error(`${label}请使用十进制数字字符串，避免科学计数法丢失精度`);
    }
  } else if (typeof value === 'string') {
    raw = value.trim().replaceAll(',', '');
  } else {
    throw new Error(`${label}无效`);
  }
  if (!DECIMAL_RE.test(raw)) throw new Error(`${label}格式无效`);
  const [intPart, fracPart = ''] = raw.split('.');
  const scale = fracPart.length;
  const digits = `${intPart}${fracPart}`.replace(/^0+(?=\d)/, '') || '0';
  const num = BigInt(digits);
  const den = 10n ** BigInt(scale);
  return { num, den, text: scale > 0 ? `${intPart.replace(/^0+(?=\d)/, '') || '0'}.${fracPart}` : digits };
}

export function formatMicrosDecimal(micros) {
  if (!Number.isSafeInteger(micros) || micros <= 0) throw new Error('基础倍率整数格式无效');
  const intPart = Math.floor(micros / 1000000);
  const fracPart = String(micros % 1000000).padStart(6, '0');
  return `${intPart}.${fracPart}`;
}

export function tierSpec(tier) {
  return LDC_TIERS[tier] || null;
}

/**
 * Pure BigInt LDC S2 V3.1 individual contribution calculation.
 *
 * Formulas:
 * - B in {700000, 550000, 400000, 250000}, C = 1.25 * B, cap = 1.625 * B.
 * - Tier softline raw score T = C / M (exact rational, never pre-rounded).
 * - L = min(P, T), H = max(P, T).
 * - [0, L]: slope M
 * - (L, H]: if P <= T -> 0.15 * M; if T < P -> min(0.35 * M, 5)
 * - (H, +inf): min(0.0525 * M, 5)
 * - Sum segments, round once (half-up) to integer, cap at 1.625 * B.
 */
export function calculateLdcPlayerContribution({ tier, multiplier, personalLine, rawScore }) {
  const spec = tierSpec(tier);
  if (!spec) throw new Error(`无效的 Tier：${tier}`);
  if (!Number.isSafeInteger(rawScore) || rawScore < 0) throw new Error('原分必须为非负整数');

  const M = parseDecimalRational(multiplier, '基础倍率');
  if (M.num <= 0n) throw new Error('基础倍率必须大于 0');
  const P = parseDecimalRational(personalLine, '个人软线');

  const C = BigInt(spec.tierSoftline); // 1.25 * B (exact integer for all 4 tiers)
  const cap = spec.hardCap; // 1.625 * B (exact integer for all 4 tiers)

  // Scale raw score S, P, T by common positive denominator K = M.num * P.den:
  // S_k = S * M.num * P.den
  // P_k = P.num * M.num
  // T_k = C * M.den * P.den   (since T = C / M = C * M.den / M.num)
  const S = BigInt(rawScore);
  const Sk = S * M.num * P.den;
  const Pk = P.num * M.num;
  const Tk = C * M.den * P.den;

  const personalFirst = Pk <= Tk;
  const Lk = personalFirst ? Pk : Tk;
  const Hk = personalFirst ? Tk : Pk;

  // Slopes scaled by 400 * M.den:
  // r1 = M = (400 * M.num) / (400 * M.den)
  // limit5 = 5 = (2000 * M.den) / (400 * M.den)
  const limit5 = 2000n * M.den;
  const clamp5 = value => (value > limit5 ? limit5 : value);

  const r1 = 400n * M.num;
  const r2 = personalFirst ? 60n * M.num : clamp5(140n * M.num);
  const r3 = clamp5(21n * M.num);

  let total = (Sk < Lk ? Sk : Lk) * r1;
  if (Sk > Lk) total += ((Sk < Hk ? Sk : Hk) - Lk) * r2;
  if (Sk > Hk) total += (Sk - Hk) * r3;

  // den = K * 400 * M.den = 400 * M.num * M.den * P.den (always even since 400 is even)
  const den = 400n * M.num * M.den * P.den;
  const unCapped = Number((total + den / 2n) / den);
  const contribution = Math.min(cap, unCapped);

  // Determine exact zone marker at S
  let zone = 'normal';
  if (contribution >= cap) {
    zone = 'capped';
  } else if (Sk >= Hk) {
    zone = 'dual-soft';
  } else if (Sk >= Lk) {
    zone = personalFirst ? 'personal-soft' : 'tier-soft';
  }

  const tierSoftlineRaw = Number(C * M.den) / Number(M.num);
  const personalLineNum = Number(P.num) / Number(P.den);
  const multiplierNum = Number(M.num) / Number(M.den);

  return {
    tier: spec.tier,
    base: spec.base,
    tierSoftline: spec.tierSoftline,
    tierSoftlineRaw,
    personalLine: personalLineNum,
    personalLineText: P.text,
    hardCap: cap,
    multiplier: multiplierNum,
    multiplierText: M.text,
    rawScore,
    contribution,
    zone,
    order: Pk === Tk ? 'equal' : personalFirst ? 'personal-first' : 'tier-first',
    capped: contribution >= cap,
  };
}

/**
 * Extract the JSON array literal assigned to `const players = [...]` from the
 * V3.1 HTML file statically — never executing any HTML/JS code.
 */
function extractPlayersArrayLiteral(html) {
  if (typeof html !== 'string' || !html.trim()) throw new Error('导入内容为空');
  const match = /\b(?:const|let|var)\s+players\s*=\s*\[/.exec(html);
  if (!match) throw new Error('未在 HTML 中找到 players 参数数组');
  const start = match.index + match[0].length - 1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  throw new Error('HTML 中 players 数组括号未闭合');
}

function summarizeTierCounts(players) {
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, total: players.length };
  for (const player of players) {
    if (counts[player.tier] !== undefined) counts[player.tier]++;
  }
  return counts;
}

/**
 * Statically parse `LDC-S2全员曲线与追分v3.1.html`.
 * Validates row format and checks T1–T4 counts (24, 24, 24, 25; total 97).
 */
export function parseLdcV31Html(html, { sourceName = 'LDC-S2 V3.1 HTML', strictCounts = true } = {}) {
  const literal = extractPlayersArrayLiteral(html);
  let rows;
  try {
    rows = JSON.parse(literal);
  } catch {
    throw new Error('HTML 中的 players 数组不是有效 JSON');
  }
  if (!Array.isArray(rows) || !rows.length) throw new Error('players 数组为空');

  const seenNames = new Set();
  const players = rows.map((row, index) => {
    if (!Array.isArray(row) || row.length !== 7) {
      throw new Error(`第 ${index + 1} 行参数格式无效，应为 7 列数组`);
    }
    const [rawName, tier, multMicros, p64, p66, p68, p70] = row;
    if (typeof rawName !== 'string' || !rawName.trim() || rawName.length > 80) {
      throw new Error(`第 ${index + 1} 行用户名无效`);
    }
    const name = rawName.trim();
    const key = name.toLowerCase();
    if (seenNames.has(key)) throw new Error(`存在重复用户名：${name}`);
    seenNames.add(key);

    if (![1, 2, 3, 4].includes(tier)) throw new Error(`${name} 的 Tier 无效：${tier}`);
    if (!Number.isSafeInteger(multMicros) || multMicros <= 0) {
      throw new Error(`${name} 的基础倍率无效：${multMicros}`);
    }
    const lines = [p64, p66, p68, p70];
    if (!lines.every(v => Number.isSafeInteger(v) && v >= 0)) {
      throw new Error(`${name} 的四阶段个人软线必须为非负整数`);
    }
    return {
      name,
      tier,
      multiplier: formatMicrosDecimal(multMicros),
      personalLines: {
        r1: String(p64),
        r2: String(p66),
        finals: String(p68),
        gf: String(p70),
      },
    };
  });

  const counts = summarizeTierCounts(players);
  const countsMatchExpected =
    counts[1] === EXPECTED_V31_COUNTS[1] &&
    counts[2] === EXPECTED_V31_COUNTS[2] &&
    counts[3] === EXPECTED_V31_COUNTS[3] &&
    counts[4] === EXPECTED_V31_COUNTS[4] &&
    counts.total === EXPECTED_V31_COUNTS.total;

  if (strictCounts && !countsMatchExpected) {
    throw new Error(
      `V3.1 公示人数校验未通过：当前 T1=${counts[1]} / T2=${counts[2]} / T3=${counts[3]} / T4=${counts[4]}（共 ${counts.total} 人），预期 24/24/24/25（共 97 人）`,
    );
  }

  return {
    version: LDC_S2_VERSION,
    precisionMode: 'public-estimate',
    sourceName: String(sourceName || 'LDC-S2 V3.1 HTML').slice(0, 120),
    importedAt: new Date().toISOString(),
    counts,
    countsMatchExpected,
    players,
  };
}

/**
 * Parse a JSON parameter file (either full-precision official parameters or public JSON).
 * Accepts:
 * {
 *   version?: "ldc-s2-v3.1",
 *   precisionMode?: "official-exact" | "public-estimate",
 *   players: [{ name, tier, multiplier, personalLines: { r1, r2, finals, gf } | [p64, p66, p68, p70], osuId? }]
 * }
 */
export function parseLdcParameterJson(text, { sourceName = 'LDC-S2 JSON' } = {}) {
  let raw;
  try {
    // Node 22+ supplies the decimal token before conversion to a binary float.
    raw = typeof text === 'string' ? JSON.parse(text, (_, value, context) =>
      typeof value === 'number' ? context.source : value) : text;
  } catch {
    throw new Error('JSON 参数文件格式无效');
  }
  const list = Array.isArray(raw) ? raw : raw?.players;
  if (!Array.isArray(list) || !list.length || list.length > 300) {
    throw new Error('JSON 缺少有效的 players 列表（1–300 人）');
  }
  const precisionMode = raw?.precisionMode === 'official-exact' ? 'official-exact' : 'public-estimate';
  const seenNames = new Set();
  const players = list.map((item, index) => {
    if (!isPlainObject(item)) throw new Error(`第 ${index + 1} 条选手记录格式无效`);
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 80) {
      throw new Error(`第 ${index + 1} 条选手用户名无效`);
    }
    const name = item.name.trim();
    const key = name.toLowerCase();
    if (seenNames.has(key)) throw new Error(`存在重复用户名：${name}`);
    seenNames.add(key);

    const tier = Number(item.tier);
    if (![1, 2, 3, 4].includes(tier)) throw new Error(`${name} 的 Tier 无效`);

    const mult = parseDecimalRational(item.multiplier, `${name} 基础倍率`);
    if (mult.num <= 0n) throw new Error(`${name} 基础倍率必须大于 0`);

    const rawLines = item.personalLines;
    let r1; let r2; let finals; let gf;
    if (Array.isArray(rawLines) && rawLines.length === 4) {
      [r1, r2, finals, gf] = rawLines;
    } else if (isPlainObject(rawLines)) {
      ({ r1, r2, finals, gf } = rawLines);
    } else {
      throw new Error(`${name} 缺少四阶段个人软线（r1/r2/finals/gf）`);
    }
    const parsedLines = {
      r1: parseDecimalRational(r1, `${name} Round 1 个人线`).text,
      r2: parseDecimalRational(r2, `${name} Round 2 个人线`).text,
      finals: parseDecimalRational(finals, `${name} Finals 个人线`).text,
      gf: parseDecimalRational(gf, `${name} Grand Finals 个人线`).text,
    };
    const osuId = item.osuId == null ? null : Number(item.osuId);
    if (osuId !== null && (!Number.isSafeInteger(osuId) || osuId <= 0)) {
      throw new Error(`${name} 的 UID 无效`);
    }
    return {
      name,
      tier,
      multiplier: mult.text,
      personalLines: parsedLines,
      ...(osuId !== null ? { osuId } : {}),
    };
  });

  const counts = summarizeTierCounts(players);
  return {
    version: typeof raw?.version === 'string' && raw.version.trim() ? raw.version.trim().slice(0, 40) : LDC_S2_VERSION,
    precisionMode,
    sourceName: String(sourceName || 'LDC-S2 JSON').slice(0, 120),
    importedAt: new Date().toISOString(),
    counts,
    countsMatchExpected:
      counts[1] === EXPECTED_V31_COUNTS[1] &&
      counts[2] === EXPECTED_V31_COUNTS[2] &&
      counts[3] === EXPECTED_V31_COUNTS[3] &&
      counts[4] === EXPECTED_V31_COUNTS[4] &&
      counts.total === EXPECTED_V31_COUNTS.total,
    players,
  };
}

export function parseLdcImportFile(content, { filename = '' } = {}) {
  if (typeof content !== 'string' || !content.trim()) throw new Error('导入文件内容为空');
  const trimmed = content.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseLdcParameterJson(trimmed, { sourceName: filename || 'LDC-S2 JSON' });
  }
  return parseLdcV31Html(content, { sourceName: filename || 'LDC-S2 V3.1 HTML', strictCounts: true });
}

export function normalizeLdcMask(input) {
  const src = isPlainObject(input) ? input : {};
  const clampInt = (val, min, max, fallback) => {
    const n = Number(val);
    return Number.isSafeInteger(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  const align = LDC_MASK_ALIGNS.includes(src.align) ? src.align : DEFAULT_LDC_MASK.align;
  return {
    align,
    width: clampInt(src.width, 120, 320, DEFAULT_LDC_MASK.width),
    height: clampInt(src.height, 32, 110, DEFAULT_LDC_MASK.height),
    offsetX: clampInt(src.offsetX, -120, 120, DEFAULT_LDC_MASK.offsetX),
    offsetY: clampInt(src.offsetY, -30, 120, DEFAULT_LDC_MASK.offsetY),
    opacity: clampInt(src.opacity, 40, 100, DEFAULT_LDC_MASK.opacity),
  };
}

export function normalizeLdcBindings(input) {
  if (!Array.isArray(input)) return [];
  if (input.length > 200) throw new Error('UID 绑定记录过多（最多 200 条）');
  const seenUids = new Set();
  const out = [];
  for (const row of input) {
    if (!isPlainObject(row)) throw new Error('UID 绑定记录格式无效');
    const osuId = Number(row.osuId);
    if (!Number.isSafeInteger(osuId) || osuId <= 0) throw new Error('绑定的 UID 必须为正整数');
    if (seenUids.has(osuId)) throw new Error(`存在重复绑定的 UID：${osuId}`);
    seenUids.add(osuId);
    if (typeof row.playerName !== 'string' || !row.playerName.trim() || row.playerName.length > 80) {
      throw new Error(`UID ${osuId} 缺少有效的选手名`);
    }
    out.push({
      osuId,
      playerName: row.playerName.trim(),
      confirmed: Boolean(row.confirmed),
    });
  }
  return out;
}

export function normalizeLdcDataset(input) {
  if (input == null) return null;
  if (!isPlainObject(input) || !Array.isArray(input.players)) throw new Error('LDC S2 参数集格式无效');
  const parsed = parseLdcParameterJson(
    {
      version: input.version || LDC_S2_VERSION,
      precisionMode: input.precisionMode === 'official-exact' ? 'official-exact' : 'public-estimate',
      players: input.players,
    },
    { sourceName: input.sourceName || 'LDC-S2' },
  );
  return {
    version: parsed.version,
    precisionMode: parsed.precisionMode,
    sourceName: typeof input.sourceName === 'string' ? input.sourceName.slice(0, 120) : parsed.sourceName,
    importedAt: typeof input.importedAt === 'string' && input.importedAt ? input.importedAt : parsed.importedAt,
    counts: parsed.counts,
    players: parsed.players,
  };
}

export function defaultLdcS2Config() {
  return {
    enabled: false,
    round: 'r1',
    officialRulesVerified: false,
    allowEstimateAutoAward: false,
    dataset: null,
    bindings: [],
    mask: { ...DEFAULT_LDC_MASK },
  };
}

export function normalizeLdcS2Config(input, current = null) {
  const base = current ? structuredClone(current) : defaultLdcS2Config();
  if (!isPlainObject(input)) return base;
  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : Boolean(base.enabled);
  const round = input.round !== undefined ? String(input.round) : (base.round || 'r1');
  if (!LDC_ROUND_BY_ID[round]) throw new Error('请选择有效的 LDC S2 轮次（Round 1 / Round 2 / Finals / Grand Finals）');
  const dataset = input.dataset !== undefined ? normalizeLdcDataset(input.dataset) : base.dataset;
  const bindings = input.bindings !== undefined ? normalizeLdcBindings(input.bindings) : (base.bindings || []);
  const mask = input.mask !== undefined
    ? normalizeLdcMask(isPlainObject(input.mask) ? { ...normalizeLdcMask(base.mask), ...input.mask } : input.mask)
    : normalizeLdcMask(base.mask);
  const officialRulesVerified =
    input.officialRulesVerified !== undefined
      ? Boolean(input.officialRulesVerified)
      : Boolean(base.officialRulesVerified);
  const allowEstimateAutoAward =
    input.allowEstimateAutoAward !== undefined
      ? Boolean(input.allowEstimateAutoAward)
      : Boolean(base.allowEstimateAutoAward);
  return {
    enabled,
    round,
    officialRulesVerified: dataset?.precisionMode === 'official-exact' ? officialRulesVerified : false,
    allowEstimateAutoAward,
    dataset,
    bindings,
    mask,
  };
}

// stable reports a modded score. Round on both sides of the LDC curve,
// using exact integer ratios so a half point cannot slip below the boundary.
export function resolveUnmoddedScore(player) {
  const clientScore = Number.isSafeInteger(player?.score) && player.score >= 0 ? player.score : null;
  const mods = player?.mods ?? null;
  const name = typeof mods === 'string' ? mods.toUpperCase().replace(/[\s+]/g, '') : '';
  const tokens = name ? name.match(/SCOREV2|NONE|NM|NF|V2|HD|HR|DT|NC/g) : null;
  let modNum = null;
  let modDen = null;
  if (tokens && tokens.join('') === name) {
    let valid = true;
    const seen = new Set();
    let num = 1;
    let den = 1;
    for (const token of tokens) {
      if (!MOD_PERCENT.has(token)) continue;
      // Nightcore implies DT in osu! bitmasks; treat DTNC as a single 1.20x speed mod, reject duplicates like HDHD.
      const canonical = token === 'NC' ? 'DT' : token;
      if (seen.has(token) || (token === 'DT' && seen.has('NC')) || (token === 'NC' && seen.has('DT'))) {
        if ((token === 'NC' && seen.has('DT') && !seen.has('NC')) || (token === 'DT' && seen.has('NC') && !seen.has('DT'))) {
          seen.add(token);
          continue;
        }
        valid = false;
        break;
      }
      seen.add(token);
      if (canonical === 'DT' && seen.has('DT') && seen.has('NC')) continue;
      num *= MOD_PERCENT.get(token);
      den *= 100;
    }
    if (valid) {
      // Reduce trailing factor of 10 pairs while keeping modDen >= 100 for clean display.
      while (den > 100 && num % 10 === 0 && den % 10 === 0) {
        num /= 10;
        den /= 10;
      }
      modNum = num;
      modDen = den;
    }
  }
  const modPercent = modNum !== null && modDen !== null ? Number(((modNum * 100) / modDen).toFixed(4)) : null;
  const base = { clientScore, mods, modPercent, modNum, modDen };
  if (Number.isSafeInteger(player?.unmoddedScore) && player.unmoddedScore >= 0) {
    return { ...base, status: 'confirmed', source: 'explicit-s', unmoddedScore: player.unmoddedScore };
  }
  if (clientScore === null) return { ...base, status: 'missing-score', source: 'none', unmoddedScore: null };
  if (!modNum || !modDen) return { ...base, status: 'unverified-mod', source: 'unknown-mods', unmoddedScore: null };
  if (modNum === modDen) return { ...base, status: 'confirmed', source: 'unmodded-client', unmoddedScore: clientScore };
  return {
    ...base, status: 'estimated', source: 'mod-estimate',
    unmoddedScore: roundRatioHalfUp(clientScore, modDen, modNum),
  };
}

/**
 * Create a map-start locked snapshot of LDC S2 parameters for an active run.
 */
export function createLdcRunLock(config, frame) {
  if (!config?.enabled) return null;
  const roundInfo = LDC_ROUND_BY_ID[config.round] || LDC_ROUNDS[0];
  const dataset = config.dataset;
  const byName = new Map((dataset?.players || []).map(p => [p.name.toLowerCase(), p]));
  const boundByUid = {};
  for (const binding of config.bindings || []) {
    if (!binding.confirmed) continue;
    const param = byName.get(binding.playerName.toLowerCase());
    if (!param) continue;
    boundByUid[String(binding.osuId)] = {
      osuId: binding.osuId,
      name: param.name,
      tier: param.tier,
      multiplier: param.multiplier,
      personalLine: param.personalLines[roundInfo.id],
    };
  }
  return {
    version: dataset?.version || LDC_S2_VERSION,
    precisionMode: dataset?.precisionMode || 'public-estimate',
    officialRulesVerified: Boolean(config.officialRulesVerified && dataset?.precisionMode === 'official-exact'),
    round: roundInfo.id,
    roundLabel: roundInfo.label,
    stageStar: roundInfo.star,
    beatmapId: Number.isSafeInteger(frame?.beatmap?.id) && frame.beatmap.id > 0 ? frame.beatmap.id : null,
    lockedAt: new Date().toISOString(),
    playersByUid: boundByUid,
  };
}

/**
 * Analyze UID bindings against rosters & observed room players.
 * Lists unmatched, duplicate, and missing-UID entries for operator verification.
 */
export function analyzeLdcBindings(config, teams, observedPlayers = []) {
  const datasetPlayers = config?.dataset?.players || [];
  const byNameLower = new Map(datasetPlayers.map(p => [p.name.toLowerCase(), p]));
  const bindings = config?.bindings || [];
  const bindingByUid = new Map(bindings.map(b => [b.osuId, b]));

  const uidsByPlayerName = new Map();
  for (const b of bindings) {
    const key = b.playerName.toLowerCase();
    const list = uidsByPlayerName.get(key) || [];
    list.push(b.osuId);
    uidsByPlayerName.set(key, list);
  }

  const duplicates = [];
  for (const [key, uids] of uidsByPlayerName.entries()) {
    if (uids.length > 1) {
      duplicates.push({ kind: 'duplicate-player', playerName: byNameLower.get(key)?.name || key, osuIds: uids });
    }
  }

  const missingUid = [];
  const unmatched = [];
  const matched = [];
  const seenCandidates = new Set();

  const inspectCandidate = (candidate, source) => {
    const name = candidate?.name?.trim() || '';
    const osuId = Number.isSafeInteger(candidate?.osuId) && candidate.osuId > 0 ? candidate.osuId : null;
    if (!name && osuId === null) return;
    const dedupeKey = osuId !== null ? `uid:${osuId}` : `name:${source}:${name.toLowerCase()}`;
    if (seenCandidates.has(dedupeKey)) return;
    seenCandidates.add(dedupeKey);

    if (osuId === null) {
      const suggestion = name ? byNameLower.get(name.toLowerCase()) || null : null;
      missingUid.push({ source, name, suggestedPlayer: suggestion?.name || null, suggestedTier: suggestion?.tier ?? null });
      return;
    }

    const existing = bindingByUid.get(osuId) || null;
    if (existing) {
      const param = byNameLower.get(existing.playerName.toLowerCase()) || null;
      if (!param) {
        unmatched.push({ source, osuId, name, reason: `已绑定「${existing.playerName}」但当前参数表中不存在` });
      } else {
        matched.push({
          source,
          osuId,
          name: name || param.name,
          playerName: param.name,
          tier: param.tier,
          multiplier: param.multiplier,
          confirmed: existing.confirmed,
        });
      }
      return;
    }

    const suggestion = name ? byNameLower.get(name.toLowerCase()) || null : null;
    unmatched.push({
      source,
      osuId,
      name,
      suggestedPlayer: suggestion?.name || null,
      suggestedTier: suggestion?.tier ?? null,
      reason: suggestion ? '按用户名找到候选，待在控制台确认绑定' : '参数表中未找到同名选手',
    });
  };

  for (const sideKey of ['a', 'b']) {
    for (const member of teams?.[sideKey]?.roster || []) {
      inspectCandidate(member, sideKey === 'a' ? '红队名单' : '蓝队名单');
    }
  }
  for (const player of observedPlayers || []) {
    if (player?.osuId > 0) {
      inspectCandidate(player, player.side === 'left' ? '房间红队' : player.side === 'right' ? '房间蓝队' : '房间');
    }
  }

  return { matched, unmatched, duplicates, missingUid };
}

/**
 * Evaluate a tosu tourney frame under LDC S2 V3.1 rules.
 * - Uses map-start `lockedSnapshot` when available, otherwise live config.
 * - Matches each client strictly by `osuId` (never by slot position!).
 * - Keeps `ipcId` for 1:1 window overlay positioning.
 * - Checks T1–T4 lineup per team and surfaces warnings without blocking display.
 * - NEVER falls back to room.totalScore when LDC contributions are incomplete/unverified.
 */
export function evaluateLdcRoom(state, frame, lockedSnapshot = null, runId = null) {
  const config = state?.match?.ldcS2;
  const room = frame?.tourney;
  const rawTotalScore = Object.fromEntries(
    SIDES.map(side => [side, Number.isSafeInteger(room?.totalScore?.[side]) && room.totalScore[side] >= 0 ? room.totalScore[side] : null]),
  );

  const lock = lockedSnapshot || createLdcRunLock(config, frame);
  const roundInfo = LDC_ROUND_BY_ID[lock?.round || config?.round || 'r1'] || LDC_ROUNDS[0];
  const version = lock?.version || LDC_S2_VERSION;
  const precisionMode = lock?.precisionMode || config?.dataset?.precisionMode || 'public-estimate';
  const publicEstimate = precisionMode !== 'official-exact';
  const officialRulesVerified = Boolean(lock?.officialRulesVerified && !publicEstimate);
  const locked = Boolean(lockedSnapshot);

  const playersByUid = lock?.playersByUid || {};
  const seenUids = new Set();
  const duplicateUids = new Set();
  for (const client of room?.players || []) {
    if (!(client?.osuId > 0)) continue;
    if (seenUids.has(client.osuId)) duplicateUids.add(client.osuId);
    seenUids.add(client.osuId);
  }

  const players = [];
  for (const client of room?.players || []) {
    if (!(client?.osuId > 0) || !SIDES.includes(client.side)) continue;
    const isDuplicate = duplicateUids.has(client.osuId);
    const param = playersByUid[String(client.osuId)] || null;
    const rawRes = resolveUnmoddedScore(client);
    const canCorrect = rawRes.status === 'unverified-mod' || rawRes.status === 'estimated';
    const estimated = publicEstimate || rawRes.modPercent > 100;
    const entry = room.ipcState === 4 && lock?.refereeScores?.[client.osuId];
    const manual = Boolean(entry && !isDuplicate && param && canCorrect &&
      entry.clientScore === rawRes.clientScore && entry.mods === rawRes.mods && entry.side === client.side);

    let calc = null;
    let scoreStatus = 'unbound';
    if (isDuplicate) {
      scoreStatus = 'duplicate-uid';
    } else if (!param) {
      scoreStatus = 'unbound';
    } else if (!manual && rawRes.unmoddedScore === null) {
      scoreStatus = rawRes.status; // 'unverified-mod' | 'missing-score'
    } else {
      calc = calculateLdcPlayerContribution({
        tier: param.tier,
        multiplier: param.multiplier,
        personalLine: param.personalLine,
        rawScore: manual ? entry.score : rawRes.unmoddedScore,
      });
      scoreStatus = estimated ? 'estimated' : 'confirmed';
    }

    players.push({
      ipcId: Number.isSafeInteger(client.ipcId) && client.ipcId >= 0 ? client.ipcId : null,
      osuId: client.osuId,
      side: client.side,
      name: param?.name || client.name || String(client.osuId),
      roomName: client.name || null,
      tier: param?.tier ?? null,
      multiplier: param ? Number(param.multiplier) : null,
      multiplierText: param?.multiplier ?? null,
      personalLineText: param?.personalLine ?? null,
      personalLine: calc?.personalLine ?? (param ? Number(param.personalLine) : null),
      tierSoftlineRaw: calc?.tierSoftlineRaw ?? null,
      hardCap: calc?.hardCap ?? (param ? tierSpec(param.tier)?.hardCap ?? null : null),
      mods: rawRes.mods,
      rawScore: rawRes.clientScore,
      unmoddedScore: calc?.rawScore ?? rawRes.unmoddedScore,
      ...(manual ? { refereeConfirmed: true } : {}),
      modPercent: rawRes.modPercent,
      canCorrect: Boolean(!isDuplicate && param && canCorrect),
      baseContribution: calc?.contribution ?? null,
      score: calc && rawRes.modNum && rawRes.modDen
        ? roundRatioHalfUp(calc.contribution, rawRes.modNum, rawRes.modDen)
        : calc?.contribution ?? null,
      zone: calc ? calc.zone : null,
      scoreStatus,
      estimated,
    });
  }

  // Validate per-team lineup (4 players, exactly T1, T2, T3, T4 each) and compute team contribution totals
  const lineupIssues = [];
  const sideStats = {};
  const totalScore = { left: null, right: null };
  const sideValidLineup = { left: false, right: false };

  for (const side of SIDES) {
    const label = side === 'left' ? '红队' : '蓝队';
    const members = players.filter(p => p.side === side);
    const tiers = members.map(p => p.tier).filter(t => [1, 2, 3, 4].includes(t));
    const missingTiers = [1, 2, 3, 4].filter(t => !tiers.includes(t));
    const tierCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const t of tiers) tierCounts[t]++;
    const dupTiers = [1, 2, 3, 4].filter(t => tierCounts[t] > 1);
    const unboundCount = members.filter(p => p.scoreStatus === 'unbound').length;
    const unverifiedCount = members.filter(p => p.scoreStatus === 'unverified-mod').length;
    const dupUidCount = members.filter(p => p.scoreStatus === 'duplicate-uid').length;

    if (members.length > 0 || [3, 4].includes(room?.ipcState)) {
      if (members.length !== 4) lineupIssues.push(`${label}当前上场 ${members.length} 人（正赛需 4 人）`);
      if (unboundCount > 0) lineupIssues.push(`${label}有 ${unboundCount} 人未确认 UID 参数绑定`);
      if (dupUidCount > 0) lineupIssues.push(`${label}存在重复 UID`);
      if (dupTiers.length > 0) lineupIssues.push(`${label}重复上场 ${dupTiers.map(t => `T${t}`).join('、')}`);
      if (missingTiers.length > 0 && unboundCount === 0) {
        lineupIssues.push(`${label}缺少 ${missingTiers.map(t => `T${t}`).join('、')}`);
      }
      if (unverifiedCount > 0) {
        lineupIssues.push(`${label}有 ${unverifiedCount} 人 Mod 未支持或缺失，原分待核对`);
      }
    }

    sideValidLineup[side] =
      members.length === 4 &&
      unboundCount === 0 &&
      dupUidCount === 0 &&
      missingTiers.length === 0 &&
      dupTiers.length === 0;

    if (sideValidLineup[side] && members.every(p => p.score !== null)) {
      totalScore[side] = members.reduce((sum, p) => sum + p.score, 0);
    }
    sideStats[side] = {
      count: members.length,
      tiersPresent: tiers,
      missingTiers,
      duplicateTiers: dupTiers,
      unboundCount,
      unverifiedCount,
      validLineup: sideValidLineup[side],
    };
  }

  const estimated = publicEstimate || players.some(p => p.estimated);
  const bothTeamsScored = SIDES.every(s => Number.isSafeInteger(totalScore[s]) && totalScore[s] >= 0);
  const bothLineupsValid = sideValidLineup.left && sideValidLineup.right;
  const hasDataset = Boolean(config?.dataset?.players?.length);
  const allowEstimateAutoAward = Boolean(config?.allowEstimateAutoAward);
  const scoreMargin = bothTeamsScored ? Math.abs(totalScore.left - totalScore.right) : null;
  const allPlayersAutoAwardable = players.every(
    p => (p.scoreStatus === 'confirmed' || p.scoreStatus === 'estimated') && !p.refereeConfirmed,
  );
  const exactAutoAwardAllowed =
    !estimated &&
    officialRulesVerified &&
    bothTeamsScored &&
    bothLineupsValid &&
    players.every(p => p.scoreStatus === 'confirmed' && !p.refereeConfirmed);
  const estimateAutoAwardEligible =
    allowEstimateAutoAward &&
    bothTeamsScored &&
    bothLineupsValid &&
    allPlayersAutoAwardable;
  const closeMarginBlocked =
    !exactAutoAwardAllowed &&
    estimateAutoAwardEligible &&
    scoreMargin !== null &&
    scoreMargin > 0 &&
    scoreMargin < LDC_AUTO_AWARD_MIN_MARGIN;

  // Allow auto-award either under exact verified rules, or when operator opts in to
  // LDC estimate auto-award with a >= 1,000 point safety margin against rounding drift.
  const autoAwardAllowed =
    exactAutoAwardAllowed ||
    (estimateAutoAwardEligible && scoreMargin !== null && scoreMargin >= LDC_AUTO_AWARD_MIN_MARGIN);

  let reason = null;
  if (!hasDataset && !locked) {
    reason = 'LDC S2 V3.1 已开启，请先导入参数表并确认 UID 绑定';
  } else if (lineupIssues.length > 0) {
    reason = `LDC S2 核对提示：${lineupIssues.join('；')}`;
  } else if (closeMarginBlocked) {
    reason = `LDC S2 分差仅 ${scoreMargin.toLocaleString('en-US')} 分（低于 ${LDC_AUTO_AWARD_MIN_MARGIN.toLocaleString('en-US')} 分保护阈值），暂不自动判胜，请与裁判核对后手动记胜`;
  } else if (estimated && !allowEstimateAutoAward) {
    reason = `LDC S2 V3.1 预估模式（${roundInfo.label} · ${roundInfo.star}★），不自动判胜`;
  } else if (estimated && allowEstimateAutoAward) {
    reason = `LDC S2 V3.1 预估模式（${roundInfo.label} · ${roundInfo.star}★ · 分差 ≥ ${LDC_AUTO_AWARD_MIN_MARGIN.toLocaleString('en-US')} 自动判胜）`;
  }

  return {
    rule: LDC_S2_RULE,
    version,
    precisionMode,
    estimated,
    officialRulesVerified,
    allowEstimateAutoAward,
    closeMarginBlocked,
    autoAwardAllowed,
    locked,
    runId,
    round: roundInfo.id,
    roundLabel: roundInfo.label,
    stageStar: roundInfo.star,
    totalScore,
    rawTotalScore,
    players,
    sideStats,
    lineupIssues,
    reason,
  };
}
