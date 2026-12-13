import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile, lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseBeatmapMetadata } from './beatmap-metadata.js';
import { slotPattern } from './showcase-pool.js';
import { localReplayMetadata, stableReplayClient } from './showcase-replay-files.js';
import { replayLimit } from './showcase-website.js';
import { StableIndex, stableFile } from './stable-files.js';

const checksumOf = bytes => createHash('md5').update(bytes).digest('hex');
export const mapLimit = 2 * 1024 * 1024;

export function readLocalMap(label, bytes) {
  if (typeof label !== 'string' || label.length > 24 || !slotPattern.test(label)) throw new Error('请填写有效 Slot，例如 NM1 或 TB。');
  const metadata = parseBeatmapMetadata(bytes.toString('utf8'), null, { local: true });
  if (!metadata?.objects || !metadata.title || !metadata.difficulty) throw new Error('请选择无 BID 的 .osu 难度文件，有 BID 请在图池配置中录入。');
  const { title, artist, difficulty } = metadata;
  if ([title, artist, difficulty].some(text => text.length > 300)) throw new Error('谱面文字过长。');
  return { id: label, label, mod: label.match(/^[A-Z]+/)[0], beatmapId: null, checksum: checksumOf(bytes), title, artist, difficulty };
}

// Website entries, IDs and version stay intact. Positions refer to the combined playback order.
export function playlist({ pool, localMaps }) {
  if (!localMaps?.length) return pool;
  const result = [...pool];
  for (const { position, map } of localMaps) result.splice(position, 0, map);
  return result;
}

export function localOrder(pool) {
  if (pool.length > 120) throw new Error('图池最多 120 张谱面。');
  const checksums = new Set();
  return pool.flatMap((map, position) => {
    if (!map.checksum) return [];
    if (!/^[a-f0-9]{32}$/.test(map.checksum) || !slotPattern.test(map.label) || map.id !== map.label) throw new Error('本地谱面信息无效。');
    if (pool.some(other => other !== map && (map.label === other.label || map.id === other.id))) throw new Error('图池 Slot ' + map.label + ' 重复，请换一个位置。');
    if (checksums.has(map.checksum)) throw new Error('该难度已在播放列表中。');
    checksums.add(map.checksum);
    return [{ position, map }];
  });
}

export function restoreLocal(saved, pool) {
  const combined = playlist({ pool, localMaps: saved.localMaps });
  const localMaps = localOrder(combined);
  const replays = (saved.replays || []).filter(item => /^[a-f0-9-]{36}$/.test(item.id) &&
    combined.some(map => map.id === item.slotId && (map.checksum ? map.checksum === item.checksum : map.beatmapId === item.beatmapId)));
  return { ...(localMaps.length && { localMaps }), ...(replays.length && { replays }) };
}

export function verifyReplay(map, option) {
  if (map.checksum && map.checksum !== option.checksum) throw new Error('回放与谱面 MD5 不一致，请选择同一版本的 .osu 和 .osr。');
}

export const replayPath = (file, id) => join(dirname(file), 'showcase-local', id + '.osr');

export async function saveReplay(file, id, bytes) {
  const path = replayPath(file, id);
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  } catch {
    throw new Error('无法保存本地回放，请检查存储目录和剩余空间。');
  }
  return { path };
}

export async function removeReplay(file, id) {
  try { await rm(replayPath(file, id), { force: true }); }
  catch (error) { console.warn('Showcase replay cleanup failed', error.code); }
}

export async function checkReplay({ file, option }) {
  try {
    const info = await lstat(file.path);
    if (!info.isFile() || info.size > replayLimit) throw new Error();
    const actual = localReplayMetadata(option.filename, await readFile(file.path));
    if (actual.checksum !== option.checksum) throw new Error();
  } catch {
    throw new Error('本地回放缺失或已变化，请重新选择 .osr。');
  }
}

export async function checkInstallation(maps, folders, client = process.platform === 'win32' ? stableReplayClient : null) {
  const status = new Map();
  const index = new StableIndex();
  try {
    if (client) {
      let game;
      try { game = dirname(await client()); }
      catch (error) { return new Map(maps.map(map => [map.id, error.message])); }
      if (game.toLowerCase() !== folders?.game.toLowerCase()) folders = { game, songs: join(game, 'Songs') };
    }
    if (!folders) throw new Error();
    const rows = await index.lookup(folders, maps.map(map => map.checksum));
    for (const map of maps) {
      const file = stableFile(folders.songs, rows.get(map.checksum), map.checksum);
      let message = '未找到谱面，请在 Stable 导入后按 F5';
      if (file) {
        try {
          message = checksumOf(await file.read()) === map.checksum ? '' : '谱面已修改，请核对版本';
        } catch { message = '无法读取谱面，请检查 Songs 目录'; }
      }
      status.set(map.id, message);
    }
  } catch {
    for (const map of maps) status.set(map.id, '未能核对安装，请启动普通 Stable 和 tosu 后重查');
  } finally { index.close(); }
  return status;
}
