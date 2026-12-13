import { readFileSync } from 'node:fs';
import { parentPort } from 'node:worker_threads';

// https://github.com/ppy/osu/wiki/Legacy-database-file-structure#osudb
// Parse in a worker. Only the requested IDs or checksums cross back to the score service.
export function indexStableDatabase(bytes) {
  let offset = 0;
  const int = () => {
    const value = bytes.readInt32LE(offset);
    offset += 4;
    return value;
  };
  const count = () => {
    const n = int();
    if (n < 0) throw new Error('INVALID_DB_COUNT');
    return n;
  };
  const string = (read = false) => {
    const tag = bytes.readUInt8(offset++);
    if (!tag) return '';
    if (tag !== 11) throw new Error('INVALID_DB_STRING');
    let size = 0, scale = 1, byte;
    do {
      byte = bytes.readUInt8(offset++);
      size += (byte & 127) * scale;
      scale *= 128;
    } while (byte & 128);
    offset += size;
    return read ? bytes.toString('utf8', offset - size, offset) : '';
  };

  const version = int();
  if (version < 20191106) throw new Error('UNSUPPORTED_STABLE_DB');
  offset += 4 + 1 + 8;
  string();
  const total = count();
  const index = new Map();
  for (let i = 0; i < total; i++) {
    for (let field = 0; field < 7; field++) string();
    const checksum = string(true).toLowerCase();
    const filename = string(true);
    offset += 1 + 6 + 8 + 16 + 8; // status, objects, modification time, difficulty, SV
    for (let mode = 0; mode < 4; mode++) {
      const pairs = count();
      offset += pairs * (version >= 20250107 ? 10 : 14);
    }
    offset += 12; // drain, duration, preview
    const points = count();
    offset += points * 17;
    const id = int();
    offset += 8 + 4 + 2 + 4 + 1; // set/thread IDs, grades, offset, leniency, mode
    string(); string(); // source, tags
    offset += 2;
    string(); // font
    offset += 10;
    const folder = string(true);
    offset += 8 + 5 + 4 + 1;
    if (!/^[a-f0-9]{32}$/.test(checksum)) continue;
    const key = id > 0 ? id : checksum;
    const entries = index.get(key) ?? [];
    entries.push({ checksum, folder, filename });
    index.set(key, entries);
  }
  if (offset + 4 !== bytes.length) throw new Error('INVALID_DB_LENGTH');
  return index;
}

if (parentPort) {
  let index, revision;
  parentPort.on('message', ({ path, stamp, ids }) => {
    if (revision !== stamp) {
      index = indexStableDatabase(readFileSync(path));
      revision = stamp;
    }
    parentPort.postMessage(new Map(ids.map(id => [id, index.get(id) ?? []])));
  });
}
