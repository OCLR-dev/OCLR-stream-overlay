import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MIME_BY_EXT } from './custom-assets.js';
import { CUSTOM_TOURNAMENT_BUNDLE_FORMAT } from './custom-template.js';

const VALID_MIMES = new Set(Object.values(MIME_BY_EXT));

function safeAssetKey(prefix, id) {
  const hash = createHash('sha256').update(String(id)).digest('hex').slice(0, 20);
  return `${prefix}-${hash}`;
}

export function createCustomBundleStore() {
  let memoryBundle = null;
  const memoryAssets = new Map();

  const pathsFor = session => {
    if (!session?.file) return null;
    const root = join(dirname(session.file), 'custom-bundle');
    return {
      root,
      manifest: join(root, 'bundle.json'),
      assetsDir: join(root, 'assets'),
      assetFile: key => join(root, 'assets', `${key}.bin`),
    };
  };

  async function load(session) {
    const paths = pathsFor(session);
    if (!paths) return memoryBundle ? structuredClone(memoryBundle) : null;
    try {
      const parsed = JSON.parse(await readFile(paths.manifest, 'utf8'));
      if (parsed?.format !== CUSTOM_TOURNAMENT_BUNDLE_FORMAT) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async function readAsset(session, key, expectedMime = null) {
    if (!key || !/^[a-z0-9-]+$/.test(key)) return null;
    const paths = pathsFor(session);
    if (!paths) {
      const item = memoryAssets.get(key);
      return item ? { buffer: item.buffer, mime: item.mime } : null;
    }
    try {
      const buffer = await readFile(paths.assetFile(key));
      const mime = expectedMime && VALID_MIMES.has(expectedMime) ? expectedMime : null;
      return mime ? { buffer, mime } : { buffer, mime: 'application/octet-stream' };
    } catch {
      return null;
    }
  }

  async function saveBundle(session, normalizedBundle, { logoAsset = null, teamAssets = new Map(), updatedAt = String(Date.now()) } = {}) {
    const nextAssets = new Map();
    const tournament = structuredClone(normalizedBundle.tournament || {});
    if (logoAsset) {
      const key = 'logo';
      nextAssets.set(key, logoAsset);
      tournament.logoAssetKey = key;
      tournament.logoMime = logoAsset.mime;
      tournament.logoUpdatedAt = updatedAt;
    }

    const teams = normalizedBundle.teams.map(team => {
      const asset = teamAssets.get(team.id);
      if (!asset) return structuredClone(team);
      const key = safeAssetKey('team', team.id);
      nextAssets.set(key, asset);
      return {
        ...structuredClone(team),
        flagAssetKey: key,
        flagMime: asset.mime,
        flagUpdatedAt: updatedAt,
      };
    });

    const record = {
      format: CUSTOM_TOURNAMENT_BUNDLE_FORMAT,
      importedAt: new Date().toISOString(),
      updatedAt,
      tournament,
      teams,
      pools: structuredClone(normalizedBundle.pools),
      matches: structuredClone(normalizedBundle.matches),
    };

    const paths = pathsFor(session);
    if (!paths) {
      memoryBundle = structuredClone(record);
      memoryAssets.clear();
      for (const [key, value] of nextAssets) memoryAssets.set(key, value);
      return record;
    }

    await mkdir(paths.assetsDir, { recursive: true, mode: 0o700 });
    const keepFiles = new Set();
    for (const [key, value] of nextAssets) {
      const target = paths.assetFile(key);
      keepFiles.add(`${key}.bin`);
      const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      await writeFile(tmp, value.buffer, { mode: 0o600 });
      await rename(tmp, target);
    }
    const existing = await readdir(paths.assetsDir).catch(() => []);
    await Promise.all(
      existing
        .filter(name => !keepFiles.has(name))
        .map(name => rm(join(paths.assetsDir, name), { force: true })),
    );
    const tmpManifest = `${paths.manifest}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmpManifest, JSON.stringify(record), { mode: 0o600 });
    await rename(tmpManifest, paths.manifest);
    return record;
  }

  async function clear(session) {
    const paths = pathsFor(session);
    if (!paths) {
      memoryBundle = null;
      memoryAssets.clear();
      return;
    }
    await rm(paths.root, { recursive: true, force: true });
  }

  function toClientView(record) {
    if (!record) return null;
    const { logoAssetKey, logoMime, logoUpdatedAt, ...tournamentPublic } = record.tournament || {};
    return {
      format: record.format,
      importedAt: record.importedAt,
      tournament: {
        ...tournamentPublic,
        hasLogo: Boolean(logoAssetKey),
        logoUrl: logoAssetKey ? `/api/custom-match/bundle/logo?v=${encodeURIComponent(logoUpdatedAt || record.updatedAt || '1')}` : null,
      },
      teams: (record.teams || []).map(team => ({
        id: team.id,
        name: team.name,
        roster: team.roster || [],
        hasFlag: Boolean(team.flagAssetKey),
        flagUrl: team.flagAssetKey
          ? `/api/custom-match/bundle/flag/${encodeURIComponent(team.id)}?v=${encodeURIComponent(team.flagUpdatedAt || record.updatedAt || '1')}`
          : null,
      })),
      pools: (record.pools || []).map(pool => ({
        id: pool.id,
        name: pool.name,
        stageName: pool.stageName || '',
        bestOf: pool.bestOf ?? null,
        mapCount: pool.entries?.length ?? 0,
        entries: pool.entries || [],
      })),
      matches: (record.matches || []).map(match => ({ ...match })),
    };
  }

  async function toExportJson(session, record, { includeAssets = true } = {}) {
    if (!record) return null;
    const { logoAssetKey, logoMime, logoUpdatedAt: _ignoredLogoAt, ...tournamentFields } = record.tournament || {};
    let logo;
    if (includeAssets && logoAssetKey) {
      const asset = await readAsset(session, logoAssetKey, logoMime);
      if (asset) logo = `data:${asset.mime};base64,${asset.buffer.toString('base64')}`;
    }
    const teams = await Promise.all((record.teams || []).map(async team => {
      let flag;
      if (includeAssets && team.flagAssetKey) {
        const asset = await readAsset(session, team.flagAssetKey, team.flagMime);
        if (asset) flag = `data:${asset.mime};base64,${asset.buffer.toString('base64')}`;
      }
      return {
        id: team.id,
        name: team.name,
        ...(flag ? { flag } : {}),
        roster: team.roster || [],
      };
    }));
    const pools = (record.pools || []).map(pool => ({ ...pool }));
    const matches = (record.matches || []).map(match => {
      const { teamAId, teamBId, ...rest } = match;
      return {
        ...rest,
        ...(teamAId ? { teamA: teamAId } : {}),
        ...(teamBId ? { teamB: teamBId } : {}),
      };
    });
    return {
      format: CUSTOM_TOURNAMENT_BUNDLE_FORMAT,
      tournament: {
        ...tournamentFields,
        ...(logo ? { logo } : {}),
      },
      teams,
      pools,
      matches,
    };
  }

  return { load, readAsset, saveBundle, clear, toClientView, toExportJson };
}
