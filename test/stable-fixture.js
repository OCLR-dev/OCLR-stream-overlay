import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const checksum = body => createHash('md5').update(body).digest('hex');
const int = value => {
  const out = Buffer.alloc(4);
  out.writeInt32LE(value);
  return out;
};
const string = text => {
  const value = Buffer.from(text);
  const prefix = [11];
  let length = value.length;
  while (length >= 128) { prefix.push((length & 127) | 128); length >>>= 7; }
  return Buffer.concat([Buffer.from([...prefix, length]), value]);
};

export function database(rows, version = 20250107) {
  const pair = version >= 20250107 ? Buffer.alloc(10) : Buffer.alloc(14);
  pair[0] = 8;
  pair[5] = pair.length === 10 ? 12 : 13;
  return Buffer.concat([int(version), int(rows.length), Buffer.alloc(9), string('test'), int(rows.length),
    ...rows.flatMap(row => [
      string('曲'.repeat(50)), Buffer.alloc(6), string(row.checksum), string(row.filename),
      Buffer.alloc(39), int(1), pair, int(0), int(0), int(0),
      Buffer.alloc(12), int(1), Buffer.alloc(17), int(row.id), Buffer.alloc(19),
      string('source'), string('tags'), Buffer.alloc(2), string('font'), Buffer.alloc(10),
      string(row.folder), Buffer.alloc(18),
    ]), int(1)]);
}

export async function installPool(dir, maps) {
  const folders = { game: join(dir, '比赛 客户端'), songs: join(dir, '自定义 Songs') };
  await mkdir(folders.game, { recursive: true });
  const rows = [];
  for (const { id, body } of maps) {
    const folder = `测试 ${id}`;
    const filename = '中文 [Hard].osu';
    await mkdir(join(folders.songs, folder), { recursive: true });
    await writeFile(join(folders.songs, folder, filename), body);
    rows.push({ id, checksum: checksum(body), folder, filename });
  }
  await writeFile(join(folders.game, 'osu!.db'), database(rows));
  return folders;
}
