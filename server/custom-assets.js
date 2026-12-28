import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_DATA_URI_CHARS = 3 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 8000;

export const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const VALID_MIMES = new Set(Object.values(MIME_BY_EXT));

const SLOT_FILES = {
  logo: { meta: 'custom-logo.json', data: 'custom-logo.bin', label: '赛事 Logo' },
  'flag-a': { meta: 'custom-flag-a.json', data: 'custom-flag-a.bin', label: '左队旗帜' },
  'flag-b': { meta: 'custom-flag-b.json', data: 'custom-flag-b.bin', label: '右队旗帜' },
};

export function detectImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) return null;
  if (buffer.length >= 8 &&
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
      buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) {
    return { ext: 'png', mime: MIME_BY_EXT.png };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: MIME_BY_EXT.jpg };
  }
  if (buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { ext: 'webp', mime: MIME_BY_EXT.webp };
  }
  // SVG check: valid UTF-8 starting with optional BOM/XML header/comments and <svg, rejecting active content.
  if (buffer.includes(0)) return null;
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (/^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg[\s\S]*?>\s*)?<svg[\s>]/i.test(text) &&
      /<\/svg>\s*$/i.test(text)) {
    if (/<(?:script|foreignObject|iframe|object|embed)\b/i.test(text) ||
        /\son[a-z]+\s*=/i.test(text) ||
        /(?:href|xlink:href)\s*=\s*["']?\s*(?:javascript:|data:text\/html)/i.test(text)) {
      return null;
    }
    return { ext: 'svg', mime: MIME_BY_EXT.svg };
  }
  return null;
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIp(address) {
  const normalized = address.replace(/^\[|\]$/g, '').toLowerCase();
  const family = isIP(normalized);
  if (family === 4) return isPrivateIpv4(normalized);
  if (family === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIpv4(mapped[1]);
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(normalized)) return true;
    if (normalized.startsWith('ff')) return true;
    return false;
  }
  return false;
}

function isBlockedHostname(hostname) {
  const clean = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!clean) return true;
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local') || clean.endsWith('.internal')) {
    return true;
  }
  if (isIP(clean)) return isPrivateIp(clean);
  return false;
}

export function decodeImageDataUri(value, label = '图片') {
  if (typeof value !== 'string' || value.length > MAX_DATA_URI_CHARS) {
    throw Object.assign(new Error(`${label}数据过大（最大 2 MiB）`), { status: 413, code: 'IMAGE_TOO_LARGE' });
  }
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|svg\+xml))((?:;[^;,]+)*),([\s\S]*)$/i.exec(value.trim());
  if (!match) {
    throw Object.assign(new Error(`${label} Data URI 格式无效，仅支持 PNG、JPEG、WebP 或 SVG`), { status: 400, code: 'INVALID_IMAGE' });
  }
  const params = (match[2] || '').split(';').map(item => item.trim().toLowerCase()).filter(Boolean);
  const isBase64 = params.includes('base64');
  const payload = match[3];
  let buffer;
  try {
    if (isBase64) {
      const cleaned = payload.replace(/\s+/g, '');
      if (!cleaned || cleaned.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
        throw new Error('INVALID_BASE64');
      }
      buffer = Buffer.from(cleaned, 'base64');
    } else {
      buffer = Buffer.from(decodeURIComponent(payload), 'utf8');
    }
  } catch {
    throw Object.assign(new Error(`${label} Data URI 编码无效`), { status: 400, code: 'INVALID_IMAGE' });
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw Object.assign(new Error(`${label}不能超过 2 MiB`), { status: 413, code: 'IMAGE_TOO_LARGE' });
  }
  const detected = detectImage(buffer);
  if (!detected) {
    throw Object.assign(new Error(`${label}仅支持 PNG、JPEG、WebP 或安全 SVG 图片（最大 2 MiB）`), { status: 400, code: 'INVALID_IMAGE' });
  }
  return { buffer, mime: detected.mime, ext: detected.ext };
}

async function readBoundedResponse(response, label) {
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_IMAGE_BYTES) {
      throw Object.assign(new Error(`${label}不能超过 2 MiB`), { status: 413, code: 'IMAGE_TOO_LARGE' });
    }
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_IMAGE_BYTES) {
        throw Object.assign(new Error(`${label}不能超过 2 MiB`), { status: 413, code: 'IMAGE_TOO_LARGE' });
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export async function fetchRemoteImage(rawUrl, fetchImpl = fetch, { label = '图片', checkDns = fetchImpl === fetch } = {}) {
  let current;
  try {
    current = new URL(rawUrl);
  } catch {
    throw Object.assign(new Error(`${label}链接格式无效`), { status: 400, code: 'INVALID_IMAGE_URL' });
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') {
      throw Object.assign(new Error(`${label}链接仅支持 http 或 https`), { status: 400, code: 'INVALID_IMAGE_URL' });
    }
    if (current.username || current.password) {
      throw Object.assign(new Error(`${label}链接不能包含认证信息`), { status: 400, code: 'INVALID_IMAGE_URL' });
    }
    if (isBlockedHostname(current.hostname)) {
      throw Object.assign(new Error(`${label}链接不能指向本机或内网地址`), { status: 400, code: 'BLOCKED_IMAGE_URL' });
    }
    if (checkDns && !isIP(current.hostname.replace(/^\[|\]$/g, ''))) {
      try {
        const records = await lookup(current.hostname, { all: true });
        if (!records.length || records.some(record => isPrivateIp(record.address))) {
          throw Object.assign(new Error(`${label}链接不能指向本机或内网地址`), { status: 400, code: 'BLOCKED_IMAGE_URL' });
        }
      } catch (error) {
        if (error.code === 'BLOCKED_IMAGE_URL') throw error;
        throw Object.assign(new Error(`${label}下载失败：无法解析域名`), { status: 400, code: 'IMAGE_FETCH_FAILED' });
      }
    }
    let response;
    try {
      response = await fetchImpl(current.href, {
        method: 'GET',
        headers: { Accept: 'image/png,image/jpeg,image/webp,image/svg+xml,image/*;q=0.8', 'User-Agent': 'oclr-stream-overlay/0.1' },
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw Object.assign(new Error(`${label}下载失败，请检查链接是否可访问或改用 Data URI`), { status: 400, code: 'IMAGE_FETCH_FAILED' });
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.('location');
      await response.body?.cancel?.().catch(() => {});
      if (!location || hop === MAX_REDIRECTS) {
        throw Object.assign(new Error(`${label}下载失败：重定向次数过多或地址缺失`), { status: 400, code: 'IMAGE_FETCH_FAILED' });
      }
      try {
        current = new URL(location, current);
      } catch {
        throw Object.assign(new Error(`${label}重定向地址无效`), { status: 400, code: 'INVALID_IMAGE_URL' });
      }
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      throw Object.assign(new Error(`${label}下载失败（HTTP ${response.status}）`), { status: 400, code: 'IMAGE_FETCH_FAILED' });
    }
    const contentLength = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
      await response.body?.cancel?.().catch(() => {});
      throw Object.assign(new Error(`${label}不能超过 2 MiB`), { status: 413, code: 'IMAGE_TOO_LARGE' });
    }
    const buffer = await readBoundedResponse(response, label);
    const detected = detectImage(buffer);
    if (!detected) {
      throw Object.assign(new Error(`${label}内容不是有效的 PNG、JPEG、WebP 或安全 SVG 图片`), { status: 400, code: 'INVALID_IMAGE' });
    }
    return { buffer, mime: detected.mime, ext: detected.ext };
  }
  throw Object.assign(new Error(`${label}下载失败`), { status: 400, code: 'IMAGE_FETCH_FAILED' });
}

export async function resolveAssetInput(input, { fetchImpl = fetch, label = '图片' } = {}) {
  if (input === undefined) return { action: 'keep' };
  if (input === null) return { action: 'clear' };
  let source = input;
  if (typeof source === 'object' && !Array.isArray(source)) {
    source = source.dataUrl ?? source.dataUri ?? source.url ?? null;
    if (source === null) return { action: 'clear' };
  }
  if (typeof source !== 'string') {
    throw Object.assign(new Error(`${label}字段格式无效，请提供图片 Data URI、http(s) 链接或 null`), { status: 400, code: 'INVALID_IMAGE' });
  }
  const trimmed = source.trim();
  if (!trimmed) return { action: 'clear' };
  if (/^data:/i.test(trimmed)) {
    const decoded = decodeImageDataUri(trimmed, label);
    return { action: 'save', ...decoded };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const downloaded = await fetchRemoteImage(trimmed, fetchImpl, { label });
    return { action: 'save', ...downloaded };
  }
  throw Object.assign(new Error(`${label}仅支持 Data URI（data:image/...）或 http/https 图片链接`), { status: 400, code: 'INVALID_IMAGE' });
}

async function readRequestBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_IMAGE_BYTES) throw Object.assign(new Error('IMAGE_TOO_LARGE'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function replyJson(res, status, value) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}

export function nextAssetStamp(...previous) {
  let max = Date.now();
  for (const item of previous) {
    const parsed = Number(item);
    if (Number.isSafeInteger(parsed) && parsed >= max) max = parsed + 1;
  }
  return String(max);
}

export function createCustomAssetStore() {
  const memory = new Map();

  const pathsFor = (session, slot) => {
    const info = SLOT_FILES[slot];
    if (!info) throw new Error(`UNKNOWN_ASSET_SLOT:${slot}`);
    if (!session?.file) return null;
    const dir = dirname(session.file);
    return { dir, meta: join(dir, info.meta), data: join(dir, info.data) };
  };

  async function load(session, slot) {
    const paths = pathsFor(session, slot);
    if (!paths) return memory.get(slot) || null;
    try {
      const meta = JSON.parse(await readFile(paths.meta, 'utf8'));
      const mime = typeof meta?.mime === 'string' && VALID_MIMES.has(meta.mime) ? meta.mime : null;
      if (!mime) return null;
      const buffer = await readFile(paths.data);
      return { buffer, mime, updatedAt: typeof meta.updatedAt === 'string' ? meta.updatedAt : null };
    } catch {
      return null;
    }
  }

  async function save(session, slot, buffer, mime, updatedAt) {
    const paths = pathsFor(session, slot);
    if (!paths) {
      memory.set(slot, { buffer, mime, updatedAt });
      return;
    }
    await mkdir(paths.dir, { recursive: true, mode: 0o700 });
    const suffix = `${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`;
    const tmpData = `${paths.data}.${suffix}`;
    const tmpMeta = `${paths.meta}.${suffix}`;
    await writeFile(tmpData, buffer, { mode: 0o600 });
    await rename(tmpData, paths.data);
    await writeFile(tmpMeta, JSON.stringify({ mime, updatedAt }), { mode: 0o600 });
    await rename(tmpMeta, paths.meta);
  }

  async function remove(session, slot) {
    const paths = pathsFor(session, slot);
    if (!paths) {
      memory.delete(slot);
      return;
    }
    await Promise.all([
      rm(paths.data, { force: true }),
      rm(paths.meta, { force: true }),
    ]);
  }

  async function toDataUri(session, slot) {
    const asset = await load(session, slot);
    if (!asset) return null;
    return `data:${asset.mime};base64,${asset.buffer.toString('base64')}`;
  }

  async function httpHandler(req, res, url, session) {
    let slot = null;
    let team = null;
    if (url.pathname === '/api/custom-logo') {
      slot = 'logo';
    } else if (url.pathname === '/api/custom-flag/a') {
      slot = 'flag-a';
      team = 'a';
    } else if (url.pathname === '/api/custom-flag/b') {
      slot = 'flag-b';
      team = 'b';
    } else {
      return false;
    }

    const label = SLOT_FILES[slot].label;
    if (!session?.state?.match?.custom) {
      replyJson(res, 403, { error: { code: 'CUSTOM_MATCH_ONLY', message: `${label}仅用于自定义赛事` } });
      return true;
    }

    if (req.method === 'GET') {
      const asset = await load(session, slot);
      if (!asset) {
        replyJson(res, 404, { error: { code: slot === 'logo' ? 'LOGO_NOT_FOUND' : 'FLAG_NOT_FOUND', message: `尚未上传${label}` } });
        return true;
      }
      res.writeHead(200, {
        'Content-Type': asset.mime,
        'Cache-Control': url.searchParams.has('v') ? 'private, max-age=300' : 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      });
      res.end(asset.buffer);
      return true;
    }

    if (req.method === 'POST') {
      let body;
      try {
        body = await readRequestBody(req);
      } catch (error) {
        if (error.status === 413) {
          replyJson(res, 413, { error: { code: slot === 'logo' ? 'LOGO_TOO_LARGE' : 'FLAG_TOO_LARGE', message: `${label}文件不能超过 2 MiB` } });
          return true;
        }
        throw error;
      }
      const detected = detectImage(body);
      if (!detected) {
        replyJson(res, 400, { error: { code: slot === 'logo' ? 'INVALID_LOGO' : 'INVALID_FLAG', message: '仅支持 PNG、JPEG、WebP 或安全 SVG 图片（最大 2 MiB）' } });
        return true;
      }
      const prevStamp = slot === 'logo'
        ? session.state.match.logoUpdatedAt
        : session.state.match.teams[team]?.flagUpdatedAt;
      const updatedAt = nextAssetStamp(prevStamp);
      await save(session, slot, body, detected.mime, updatedAt);
      if (slot === 'logo') {
        await session.command({
          id: randomUUID(),
          version: session.state.version,
          type: 'setting',
          payload: { field: 'logoUpdatedAt', value: updatedAt },
        });
        replyJson(res, 200, {
          updatedAt,
          mime: detected.mime,
          url: `/api/custom-logo?v=${encodeURIComponent(updatedAt)}`,
        });
      } else {
        await session.command({
          id: randomUUID(),
          version: session.state.version,
          type: 'setting',
          payload: { field: 'team-flag', team, value: updatedAt },
        });
        replyJson(res, 200, {
          team,
          updatedAt,
          mime: detected.mime,
          url: `/api/custom-flag/${team}?v=${encodeURIComponent(updatedAt)}`,
        });
      }
      return true;
    }

    if (req.method === 'DELETE') {
      await remove(session, slot);
      if (slot === 'logo') {
        if (session.state.match.logoUpdatedAt !== null) {
          await session.command({
            id: randomUUID(),
            version: session.state.version,
            type: 'setting',
            payload: { field: 'logoUpdatedAt', value: null },
          });
        }
      } else if (session.state.match.teams[team]?.flagUpdatedAt) {
        await session.command({
          id: randomUUID(),
          version: session.state.version,
          type: 'setting',
          payload: { field: 'team-flag', team, value: null },
        });
      }
      replyJson(res, 200, { removed: true });
      return true;
    }

    res.writeHead(405, { Allow: 'GET, POST, DELETE' });
    res.end();
    return true;
  }

  return { load, save, remove, toDataUri, httpHandler };
}
