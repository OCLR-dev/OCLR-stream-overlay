import { randomUUID } from 'node:crypto';
import { nextAssetStamp, resolveAssetInput } from './custom-assets.js';
import { createCustomBundleStore } from './custom-bundle.js';
import {
  CUSTOM_TOURNAMENT_BUNDLE_FORMAT,
  exportCustomMatchConfig,
  normalizeCustomMatchConfig,
  normalizeTournamentBundle,
  sampleTournamentBundle,
} from './custom-template.js';
import { SessionRejection, transition } from './session/model.js';

const MAX_IMPORT_JSON_BYTES = 24 * 1024 * 1024;
const MAX_CONCURRENT_ASSET_FETCHES = 6;

const RULE_OVERRIDE_KEYS = [
  'mode', 'source', 'exEnabled', 'fmEzMultiplier', 'banCount', 'allowSameModBan',
  'logoMode', 'accentColor', 'showStreamChat', 'showVictoryRecap', 'bpPreset', 'bpRule', 'ldcS2',
];

function replyJson(res, status, value, extra = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  });
  res.end(JSON.stringify(value));
}

function replyImage(res, asset, cache) {
  res.writeHead(200, {
    'Content-Type': asset.mime,
    'Cache-Control': cache ? 'private, max-age=300' : 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(asset.buffer);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_IMPORT_JSON_BYTES) {
      throw Object.assign(new Error('导入 JSON 过大（最大 24 MiB）'), { status: 413, code: 'IMPORT_TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('JSON 格式无效，请检查语法'), { status: 400, code: 'INVALID_JSON' });
  }
}

function safeDownloadFilename(title, suffix = 'config') {
  const slug = String(title || 'custom-match')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return `${slug || 'custom-match'}-${suffix}.json`;
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function mergeRuleLayer(target, layer) {
  if (!layer) return;
  for (const key of RULE_OVERRIDE_KEYS) {
    if (layer[key] !== undefined) target[key] = layer[key];
  }
  // If a higher-priority layer explicitly sets bpPreset, clear inherited bpRule and vice versa.
  if (layer.bpPreset) delete target.bpRule;
  else if (typeof layer.bpRule === 'string' && layer.bpRule.trim()) delete target.bpPreset;
}

export function createCustomImportHandler(assetStore, fetchImpl = fetch, bundleStore = createCustomBundleStore()) {
  async function handleBundleImport(res, session, rawBundle, { applyTournamentBranding = true, merge = false } = {}) {
    const existingBundle = await bundleStore.load(session);
    let parsed;
    try {
      parsed = normalizeTournamentBundle(rawBundle, { existing: existingBundle, merge });
    } catch (error) {
      const message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
        ? error.message
        : '赛事资料包格式无效';
      replyJson(res, 400, { error: { code: 'INVALID_TOURNAMENT_BUNDLE', message } });
      return;
    }

    const warnings = [...parsed.warnings];
    let logoAsset = null;
    if (parsed.logoSource !== undefined) {
      try {
        const resolved = await resolveAssetInput(parsed.logoSource, { fetchImpl, label: '赛事 Logo' });
        if (resolved.action === 'save') logoAsset = { buffer: resolved.buffer, mime: resolved.mime };
      } catch (error) {
        if (error.code === 'IMAGE_FETCH_FAILED') {
          warnings.push(`赛事 Logo 下载失败，已跳过（${error.message}）`);
        } else {
          replyJson(res, error.status || 400, {
            error: { code: error.code || 'INVALID_IMAGE', message: error.message || '赛事 Logo 无效' },
          });
          return;
        }
      }
    } else if (existingBundle?.tournament?.logoAssetKey) {
      logoAsset = await bundleStore.readAsset(
        session,
        existingBundle.tournament.logoAssetKey,
        existingBundle.tournament.logoMime,
      );
    }

    const teamAssets = new Map();
    const flagTasks = [...parsed.teamFlagSources.entries()].map(([teamId, source]) => ({
      teamId,
      teamName: parsed.bundle.teams.find(t => t.id === teamId)?.name || teamId,
      source,
    }));

    try {
      await mapConcurrent(flagTasks, MAX_CONCURRENT_ASSET_FETCHES, async task => {
        try {
          const resolved = await resolveAssetInput(task.source, { fetchImpl, label: `队伍「${task.teamName}」旗帜` });
          if (resolved.action === 'save') {
            teamAssets.set(task.teamId, { buffer: resolved.buffer, mime: resolved.mime });
          }
        } catch (error) {
          // Public remote URL fetch errors should not block an entire 32-team bundle import;
          // security errors (SSRF / invalid or unsafe SVG / oversized) still fail fast.
          if (error.code === 'IMAGE_FETCH_FAILED') {
            warnings.push(`队伍「${task.teamName}」旗帜下载失败，已回退为首字标识`);
            return;
          }
          throw error;
        }
      });
    } catch (error) {
      replyJson(res, error.status || 400, {
        error: { code: error.code || 'INVALID_IMAGE', message: error.message || '队伍旗帜校验失败' },
      });
      return;
    }

    // Preserve already-cached team flags whenever an incoming team omits the `flag` field.
    if (existingBundle?.teams?.length) {
      const existingTeamById = new Map(existingBundle.teams.map(t => [t.id, t]));
      await Promise.all(parsed.bundle.teams.map(async team => {
        if (parsed.teamFlagSources.has(team.id) || teamAssets.has(team.id)) return;
        const prev = existingTeamById.get(team.id);
        if (!prev?.flagAssetKey) return;
        const cached = await bundleStore.readAsset(session, prev.flagAssetKey, prev.flagMime);
        if (cached) teamAssets.set(team.id, cached);
      }));
    }

    const updatedAt = nextAssetStamp(
      existingBundle?.updatedAt,
      session.state.match.logoUpdatedAt,
      session.state.match.teams.a?.flagUpdatedAt,
      session.state.match.teams.b?.flagUpdatedAt,
    );

    const saved = await bundleStore.saveBundle(session, parsed.bundle, {
      logoAsset,
      teamAssets,
      updatedAt,
    });

    // Apply non-destructive tournament branding (title, logo, visual settings) right away when safe.
    if (applyTournamentBranding) {
      const brandConfig = {};
      const t = parsed.bundle.tournament || {};
      if (t.title) brandConfig.title = t.title;
      for (const field of ['accentColor', 'showStreamChat', 'showVictoryRecap', 'source', 'logoMode']) {
        if (t[field] !== undefined) brandConfig[field] = t[field];
      }
      if (logoAsset && parsed.logoSource !== undefined) {
        brandConfig.logoUpdatedAt = updatedAt;
      }
      if (Object.keys(brandConfig).length > 0) {
        const cmd = version => ({
          id: randomUUID(),
          version,
          type: 'import-custom-config',
          payload: { reset: false, config: brandConfig },
        });
        try {
          transition(session.state, cmd(session.state.version));
          if (logoAsset && parsed.logoSource !== undefined) {
            await assetStore.save(session, 'logo', logoAsset.buffer, logoAsset.mime, updatedAt);
          }
          await session.command(cmd(session.state.version));
        } catch {
          warnings.push('资料包已保存；部分赛事默认视觉未自动覆写当前比赛，切场时会一并应用');
        }
      }
    }

    replyJson(res, 200, {
      ok: true,
      kind: 'bundle',
      merged: parsed.merged,
      bundle: bundleStore.toClientView(saved),
      warnings,
      cachedFlags: teamAssets.size,
      snapshot: session.snapshot(),
    });
  }

  async function handleBundlePoolUpsert(req, res, session) {
    const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      replyJson(res, 415, { error: { code: 'JSON_CONTENT_TYPE_REQUIRED', message: '请使用 Content-Type: application/json' } });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      replyJson(res, error.status || 400, { error: { code: error.code || 'INVALID_JSON', message: error.message } });
      return;
    }
    const existingBundle = await bundleStore.load(session);
    if (!existingBundle) {
      replyJson(res, 404, { error: { code: 'BUNDLE_NOT_FOUND', message: '请先导入赛事资料包，再追加或更新图池' } });
      return;
    }
    const poolInput = {
      ...(typeof body?.id === 'string' && body.id.trim() ? { id: body.id.trim() } : {}),
      ...(typeof body?.name === 'string' ? { name: body.name } : {}),
      ...(typeof body?.stageName === 'string' ? { stageName: body.stageName } : {}),
      ...(body?.bestOf !== undefined ? { bestOf: body.bestOf } : {}),
      entries: body?.entries ?? body?.maps ?? body?.pool,
    };
    let parsed;
    try {
      parsed = normalizeTournamentBundle(
        { format: CUSTOM_TOURNAMENT_BUNDLE_FORMAT, merge: true, pools: [poolInput] },
        { existing: existingBundle, merge: true },
      );
    } catch (error) {
      const message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
        ? error.message
        : '图池格式无效';
      replyJson(res, 400, { error: { code: 'INVALID_POOL', message } });
      return;
    }
    const logoAsset = existingBundle.tournament?.logoAssetKey
      ? await bundleStore.readAsset(session, existingBundle.tournament.logoAssetKey, existingBundle.tournament.logoMime)
      : null;
    const teamAssets = new Map();
    await Promise.all((existingBundle.teams || []).map(async team => {
      if (!team.flagAssetKey) return;
      const cached = await bundleStore.readAsset(session, team.flagAssetKey, team.flagMime);
      if (cached) teamAssets.set(team.id, cached);
    }));
    const updatedAt = nextAssetStamp(existingBundle.updatedAt);
    const saved = await bundleStore.saveBundle(session, parsed.bundle, { logoAsset, teamAssets, updatedAt });
    const savedPool = poolInput.id
      ? saved.pools.find(p => p.id === poolInput.id)
      : saved.pools.at(-1);
    replyJson(res, 200, {
      ok: true,
      pool: savedPool || null,
      bundle: bundleStore.toClientView(saved),
    });
  }

  async function handleBundleApply(req, res, session) {
    const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      replyJson(res, 415, { error: { code: 'JSON_CONTENT_TYPE_REQUIRED', message: '请使用 Content-Type: application/json' } });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      replyJson(res, error.status || 400, { error: { code: error.code || 'INVALID_JSON', message: error.message } });
      return;
    }

    const record = await bundleStore.load(session);
    if (!record) {
      replyJson(res, 404, { error: { code: 'BUNDLE_NOT_FOUND', message: '尚未导入赛事资料包' } });
      return;
    }

    const match = body?.matchId ? record.matches.find(item => item.id === body.matchId) || null : null;
    if (body?.matchId && !match) {
      replyJson(res, 400, { error: { code: 'MATCH_NOT_FOUND', message: '未在资料包中找到指定场次' } });
      return;
    }

    const leftId = body?.leftTeamId !== undefined ? body.leftTeamId : match?.teamAId;
    const rightId = body?.rightTeamId !== undefined ? body.rightTeamId : match?.teamBId;
    const poolId = body?.poolId !== undefined ? body.poolId : match?.poolId;

    const leftTeam = leftId ? record.teams.find(t => t.id === leftId) || null : null;
    const rightTeam = rightId ? record.teams.find(t => t.id === rightId) || null : null;
    const pool = poolId ? record.pools.find(p => p.id === poolId) || null : null;

    if (leftId && !leftTeam) {
      replyJson(res, 400, { error: { code: 'TEAM_NOT_FOUND', message: '未在资料包中找到左队' } });
      return;
    }
    if (rightId && !rightTeam) {
      replyJson(res, 400, { error: { code: 'TEAM_NOT_FOUND', message: '未在资料包中找到右队' } });
      return;
    }
    if (leftTeam && rightTeam && leftTeam.id === rightTeam.id) {
      replyJson(res, 400, { error: { code: 'DUPLICATE_TEAM', message: '左右队伍不能相同' } });
      return;
    }
    if (poolId && !pool) {
      replyJson(res, 400, { error: { code: 'POOL_NOT_FOUND', message: '未在资料包中找到指定图池' } });
      return;
    }
    if (!leftTeam && !rightTeam && !pool) {
      replyJson(res, 400, { error: { code: 'SELECTION_REQUIRED', message: '请至少选择队伍或图池后再应用' } });
      return;
    }

    const reset = body?.reset === true;
    const keepRoomBinding = body?.keepRoomBinding === true;
    const configPayload = {};

    if (record.tournament?.title) configPayload.title = record.tournament.title;
    mergeRuleLayer(configPayload, record.tournament);
    mergeRuleLayer(configPayload, pool);
    mergeRuleLayer(configPayload, match);

    const stageName = body?.stageName !== undefined
      ? String(body.stageName ?? '')
      : (match?.stageName ?? pool?.stageName);
    if (stageName !== undefined) configPayload.stageName = stageName;

    const bestOf = body?.bestOf !== undefined
      ? body.bestOf
      : (match?.bestOf ?? pool?.bestOf);
    if (bestOf !== undefined) configPayload.bestOf = bestOf;

    if (pool) configPayload.pool = pool.entries;

    const updatedAt = nextAssetStamp(
      session.state.match.logoUpdatedAt,
      session.state.match.teams.a?.flagUpdatedAt,
      session.state.match.teams.b?.flagUpdatedAt,
    );

    const [logoAsset, flagAAsset, flagBAsset] = await Promise.all([
      record.tournament?.logoAssetKey ? bundleStore.readAsset(session, record.tournament.logoAssetKey, record.tournament.logoMime) : null,
      leftTeam?.flagAssetKey ? bundleStore.readAsset(session, leftTeam.flagAssetKey, leftTeam.flagMime) : null,
      rightTeam?.flagAssetKey ? bundleStore.readAsset(session, rightTeam.flagAssetKey, rightTeam.flagMime) : null,
    ]);

    if (logoAsset) {
      configPayload.logoUpdatedAt = updatedAt;
    }

    if (leftTeam || rightTeam) {
      configPayload.teams = {};
      if (leftTeam) {
        configPayload.teams.a = {
          id: leftTeam.id,
          name: leftTeam.name,
          roster: leftTeam.roster,
          flagUpdatedAt: flagAAsset ? updatedAt : null,
        };
      }
      if (rightTeam) {
        configPayload.teams.b = {
          id: rightTeam.id,
          name: rightTeam.name,
          roster: rightTeam.roster,
          flagUpdatedAt: flagBAsset ? updatedAt : null,
        };
      }
    }

    const buildCommand = version => ({
      id: randomUUID(),
      version,
      type: 'import-custom-config',
      payload: { reset, keepRoomBinding, config: configPayload },
    });

    try {
      transition(session.state, buildCommand(session.state.version));
    } catch (error) {
      const message = error instanceof SessionRejection || /[\u4e00-\u9fff]/.test(error?.message || '')
        ? error.message
        : '当前比赛已有进度与目标配置冲突，请点「存档并切换为新场」';
      replyJson(res, 409, {
        error: { code: 'IMPORT_CONFLICT', message },
        snapshot: session.snapshot(),
      });
      return;
    }

    try {
      if (reset && typeof session.archive === 'function') {
        await session.archive();
      }
      const writes = [];
      if (logoAsset) writes.push(assetStore.save(session, 'logo', logoAsset.buffer, logoAsset.mime, updatedAt));
      if (leftTeam) {
        writes.push(flagAAsset
          ? assetStore.save(session, 'flag-a', flagAAsset.buffer, flagAAsset.mime, updatedAt)
          : assetStore.remove(session, 'flag-a'));
      } else if (reset) {
        writes.push(assetStore.remove(session, 'flag-a'));
      }
      if (rightTeam) {
        writes.push(flagBAsset
          ? assetStore.save(session, 'flag-b', flagBAsset.buffer, flagBAsset.mime, updatedAt)
          : assetStore.remove(session, 'flag-b'));
      } else if (reset) {
        writes.push(assetStore.remove(session, 'flag-b'));
      }
      await Promise.all(writes);
      const snapshot = await session.command(buildCommand(session.state.version));
      replyJson(res, 200, {
        ok: true,
        reset,
        snapshot,
      });
    } catch (error) {
      const message = error instanceof SessionRejection || /[\u4e00-\u9fff]/.test(error?.message || '')
        ? error.message
        : '切场失败，请核对最新比赛状态后重试';
      replyJson(res, 409, {
        error: { code: 'BUNDLE_APPLY_FAILED', message },
        snapshot: session.snapshot(),
      });
    }
  }

  return async function customImportHttp(req, res, url, session) {
    const isImportRoute =
      url.pathname === '/api/custom-match/config' ||
      url.pathname === '/api/custom-match/import' ||
      url.pathname === '/api/custom-match/bundle' ||
      url.pathname === '/api/custom-match/bundle/apply' ||
      url.pathname === '/api/custom-match/bundle/pool' ||
      url.pathname === '/api/custom-match/bundle/logo' ||
      url.pathname.startsWith('/api/custom-match/bundle/flag/');
    if (!isImportRoute) return false;

    if (!session) {
      replyJson(res, 503, { error: { code: 'SESSION_SERVICE_REQUIRED', message: '会话服务尚未就绪' } });
      return true;
    }
    if (!session.state?.match?.custom) {
      replyJson(res, 403, { error: { code: 'CUSTOM_MATCH_ONLY', message: '外部 JSON 导入导出仅用于自定义赛事' } });
      return true;
    }

    if (url.pathname === '/api/custom-match/bundle/logo') {
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' });
        res.end();
        return true;
      }
      const record = await bundleStore.load(session);
      const asset = record?.tournament?.logoAssetKey
        ? await bundleStore.readAsset(session, record.tournament.logoAssetKey, record.tournament.logoMime)
        : null;
      if (!asset) {
        replyJson(res, 404, { error: { code: 'LOGO_NOT_FOUND', message: '资料包中未包含赛事 Logo' } });
        return true;
      }
      replyImage(res, asset, url.searchParams.has('v'));
      return true;
    }

    if (url.pathname.startsWith('/api/custom-match/bundle/flag/')) {
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' });
        res.end();
        return true;
      }
      let teamId;
      try {
        teamId = decodeURIComponent(url.pathname.slice('/api/custom-match/bundle/flag/'.length));
      } catch {
        replyJson(res, 400, { error: { code: 'INVALID_TEAM_ID', message: '队伍 ID 无效' } });
        return true;
      }
      const record = await bundleStore.load(session);
      const team = record?.teams?.find(item => item.id === teamId);
      const asset = team?.flagAssetKey
        ? await bundleStore.readAsset(session, team.flagAssetKey, team.flagMime)
        : null;
      if (!asset) {
        replyJson(res, 404, { error: { code: 'FLAG_NOT_FOUND', message: '该队伍未配置队旗' } });
        return true;
      }
      replyImage(res, asset, url.searchParams.has('v'));
      return true;
    }

    if (url.pathname === '/api/custom-match/bundle') {
      if (req.method === 'GET') {
        if (url.searchParams.get('template') === '1') {
          const sample = sampleTournamentBundle();
          replyJson(res, 200, sample, {
            'Content-Disposition': 'attachment; filename="custom-tournament-bundle-template.json"',
          });
          return true;
        }
        const record = await bundleStore.load(session);
        if (url.searchParams.get('download') === '1') {
          if (!record) {
            replyJson(res, 404, { error: { code: 'BUNDLE_NOT_FOUND', message: '尚未导入赛事资料包' } });
            return true;
          }
          const includeAssets = url.searchParams.get('includeAssets') !== '0';
          const exported = await bundleStore.toExportJson(session, record, { includeAssets });
          const filename = safeDownloadFilename(record.tournament?.title || 'tournament', 'bundle');
          replyJson(res, 200, exported, {
            'Content-Disposition': `attachment; filename="tournament-bundle.json"; filename*=UTF-8''${encodeURIComponent(filename)}`,
          });
          return true;
        }
        replyJson(res, 200, { bundle: bundleStore.toClientView(record) });
        return true;
      }
      if (req.method === 'DELETE') {
        await bundleStore.clear(session);
        replyJson(res, 200, { cleared: true });
        return true;
      }
      res.writeHead(405, { Allow: 'GET, DELETE' });
      res.end();
      return true;
    }

    if (url.pathname === '/api/custom-match/bundle/apply') {
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' });
        res.end();
        return true;
      }
      await handleBundleApply(req, res, session);
      return true;
    }

    if (url.pathname === '/api/custom-match/bundle/pool') {
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' });
        res.end();
        return true;
      }
      await handleBundlePoolUpsert(req, res, session);
      return true;
    }

    if (url.pathname === '/api/custom-match/config') {
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' });
        res.end();
        return true;
      }
      const includeAssets = url.searchParams.get('includeAssets') !== '0';
      const [logo, flagA, flagB] = includeAssets
        ? await Promise.all([
          session.state.match.logoUpdatedAt ? assetStore.toDataUri(session, 'logo') : null,
          session.state.match.teams.a?.flagUpdatedAt ? assetStore.toDataUri(session, 'flag-a') : null,
          session.state.match.teams.b?.flagUpdatedAt ? assetStore.toDataUri(session, 'flag-b') : null,
        ])
        : [null, null, null];
      const payload = exportCustomMatchConfig(session.state, { logo, flagA, flagB });
      const extra = {};
      if (url.searchParams.get('download') === '1') {
        const filename = safeDownloadFilename(session.state.match.title, 'config');
        extra['Content-Disposition'] = `attachment; filename="match-config.json"; filename*=UTF-8''${encodeURIComponent(filename)}`;
      }
      replyJson(res, 200, payload, extra);
      return true;
    }

    // POST /api/custom-match/import (auto-detects single match or tournament bundle)
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' });
      res.end();
      return true;
    }
    const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      replyJson(res, 415, { error: { code: 'JSON_CONTENT_TYPE_REQUIRED', message: '请使用 Content-Type: application/json 发送配置' } });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      replyJson(res, error.status || 400, { error: { code: error.code || 'INVALID_JSON', message: error.message } });
      return true;
    }

    const wrapped = body && typeof body === 'object' && !Array.isArray(body) &&
      Object.hasOwn(body, 'config') && !Object.hasOwn(body, 'format');
    const rawConfig = wrapped ? body.config : body;

    if (rawConfig?.format === CUSTOM_TOURNAMENT_BUNDLE_FORMAT) {
      const merge = wrapped && body.merge !== undefined
        ? body.merge === true
        : rawConfig.merge === true || ['1', 'true'].includes((url.searchParams.get('merge') || '').toLowerCase());
      await handleBundleImport(res, session, rawConfig, {
        applyTournamentBranding: body?.applyTournamentBranding !== false,
        merge,
      });
      return true;
    }

    const reset = wrapped && body.reset !== undefined
      ? body.reset === true
      : ['1', 'true'].includes((url.searchParams.get('reset') || '').toLowerCase());
    const keepRoomBinding = wrapped && body.keepRoomBinding !== undefined
      ? body.keepRoomBinding === true
      : ['1', 'true'].includes((url.searchParams.get('keepRoomBinding') || '').toLowerCase());

    let parsed;
    try {
      parsed = normalizeCustomMatchConfig(rawConfig, { requireComplete: false });
    } catch (error) {
      const message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
        ? error.message
        : '比赛配置格式无效';
      replyJson(res, 400, { error: { code: 'INVALID_MATCH_CONFIG', message } });
      return true;
    }

    let resolvedLogo;
    let resolvedFlagA;
    let resolvedFlagB;
    try {
      [resolvedLogo, resolvedFlagA, resolvedFlagB] = await Promise.all([
        resolveAssetInput(parsed.assets.logo, { fetchImpl, label: '赛事 Logo' }),
        resolveAssetInput(parsed.assets.flagA, { fetchImpl, label: '左队旗帜' }),
        resolveAssetInput(parsed.assets.flagB, { fetchImpl, label: '右队旗帜' }),
      ]);
    } catch (error) {
      const status = error.status || 400;
      const code = error.code || 'INVALID_IMAGE';
      const message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
        ? error.message
        : '导入图片失败，请检查 Data URI 或链接';
      replyJson(res, status, { error: { code, message } });
      return true;
    }

    const updatedAt = nextAssetStamp(
      session.state.match.logoUpdatedAt,
      session.state.match.teams.a?.flagUpdatedAt,
      session.state.match.teams.b?.flagUpdatedAt,
    );
    const configPayload = structuredClone(parsed.config);
    if (resolvedLogo.action === 'save') {
      configPayload.logoUpdatedAt = updatedAt;
    } else if (resolvedLogo.action === 'clear') {
      configPayload.logoUpdatedAt = null;
    }

    const applyTeamFlag = (side, resolved) => {
      if (resolved.action === 'keep') return;
      configPayload.teams ||= {};
      configPayload.teams[side] ||= {};
      configPayload.teams[side].flagUpdatedAt = resolved.action === 'save' ? updatedAt : null;
    };
    applyTeamFlag('a', resolvedFlagA);
    applyTeamFlag('b', resolvedFlagB);

    const buildCommand = version => ({
      id: randomUUID(),
      version,
      type: 'import-custom-config',
      payload: {
        reset,
        keepRoomBinding,
        config: configPayload,
      },
    });

    // Dry-run validation before archiving or writing any asset files.
    try {
      transition(session.state, buildCommand(session.state.version));
    } catch (error) {
      const message = error instanceof SessionRejection || /[\u4e00-\u9fff]/.test(error?.message || '')
        ? error.message
        : '配置无法应用到当前比赛状态，可勾选「先存档初始化新场再导入」重试';
      replyJson(res, 409, {
        error: { code: 'IMPORT_CONFLICT', message },
        snapshot: session.snapshot(),
      });
      return true;
    }

    const writeAsset = async (slot, resolved, clearOnReset = false) => {
      if (resolved.action === 'save') {
        await assetStore.save(session, slot, resolved.buffer, resolved.mime, updatedAt);
        return 'updated';
      }
      if (resolved.action === 'clear' || (clearOnReset && reset)) {
        await assetStore.remove(session, slot);
        return 'cleared';
      }
      return 'kept';
    };

    try {
      if (reset && typeof session.archive === 'function') {
        await session.archive();
      }
      const [logoStatus, flagAStatus, flagBStatus] = await Promise.all([
        writeAsset('logo', resolvedLogo, false),
        writeAsset('flag-a', resolvedFlagA, true),
        writeAsset('flag-b', resolvedFlagB, true),
      ]);
      const snapshot = await session.command(buildCommand(session.state.version));
      replyJson(res, 200, {
        ok: true,
        kind: 'match',
        reset,
        warnings: parsed.warnings,
        importedAssets: {
          logo: logoStatus,
          flagA: flagAStatus,
          flagB: flagBStatus,
        },
        snapshot,
      });
    } catch (error) {
      const message = error instanceof SessionRejection || /[\u4e00-\u9fff]/.test(error?.message || '')
        ? error.message
        : '导入失败，请核对最新比赛状态后重试';
      replyJson(res, 409, {
        error: { code: 'IMPORT_FAILED', message },
        snapshot: session.snapshot(),
      });
    }
    return true;
  };
}
