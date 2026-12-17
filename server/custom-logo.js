import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const MAX_BYTES = 2 * 1024 * 1024;
const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

function detectImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_BYTES) return null;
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

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BYTES) throw Object.assign(new Error('LOGO_TOO_LARGE'), { status: 413 });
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

export function createCustomLogoHandler() {
  let memory = null;
  const pathsFor = session => {
    if (!session?.file) return null;
    const dir = dirname(session.file);
    return { dir, meta: join(dir, 'custom-logo.json'), data: join(dir, 'custom-logo.bin') };
  };

  async function loadLogo(session) {
    const paths = pathsFor(session);
    if (!paths) return memory;
    try {
      const meta = JSON.parse(await readFile(paths.meta, 'utf8'));
      const mime = typeof meta?.mime === 'string' && Object.values(MIME_BY_EXT).includes(meta.mime) ? meta.mime : null;
      if (!mime) return null;
      const buffer = await readFile(paths.data);
      return { buffer, mime, updatedAt: typeof meta.updatedAt === 'string' ? meta.updatedAt : null };
    } catch {
      return null;
    }
  }

  async function saveLogo(session, buffer, mime, updatedAt) {
    const paths = pathsFor(session);
    if (!paths) {
      memory = { buffer, mime, updatedAt };
      return;
    }
    await mkdir(paths.dir, { recursive: true, mode: 0o700 });
    const tmpData = `${paths.data}.${process.pid}.${Date.now()}.tmp`;
    const tmpMeta = `${paths.meta}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmpData, buffer, { mode: 0o600 });
    await rename(tmpData, paths.data);
    await writeFile(tmpMeta, JSON.stringify({ mime, updatedAt }), { mode: 0o600 });
    await rename(tmpMeta, paths.meta);
  }

  async function removeLogo(session) {
    const paths = pathsFor(session);
    if (!paths) {
      memory = null;
      return;
    }
    await Promise.all([
      rm(paths.data, { force: true }),
      rm(paths.meta, { force: true }),
    ]);
  }

  return async function customLogoHttp(req, res, url, session) {
    if (url.pathname !== '/api/custom-logo') return false;
    if (!session?.state?.match?.custom) {
      replyJson(res, 403, { error: { code: 'CUSTOM_MATCH_ONLY', message: '赛事 Logo 上传仅用于自定义赛事' } });
      return true;
    }

    if (req.method === 'GET') {
      const logo = await loadLogo(session);
      if (!logo) {
        replyJson(res, 404, { error: { code: 'LOGO_NOT_FOUND', message: '尚未上传赛事 Logo' } });
        return true;
      }
      res.writeHead(200, {
        'Content-Type': logo.mime,
        'Cache-Control': url.searchParams.has('v') ? 'private, max-age=300' : 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      });
      res.end(logo.buffer);
      return true;
    }

    if (req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (error) {
        if (error.status === 413) {
          replyJson(res, 413, { error: { code: 'LOGO_TOO_LARGE', message: 'Logo 文件不能超过 2 MiB' } });
          return true;
        }
        throw error;
      }
      const detected = detectImage(body);
      if (!detected) {
        replyJson(res, 400, { error: { code: 'INVALID_LOGO', message: '仅支持 PNG、JPEG、WebP 或安全 SVG 图片（最大 2 MiB）' } });
        return true;
      }
      const updatedAt = String(Date.now());
      await saveLogo(session, body, detected.mime, updatedAt);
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
      return true;
    }

    if (req.method === 'DELETE') {
      await removeLogo(session);
      if (session.state.match.logoUpdatedAt !== null) {
        await session.command({
          id: randomUUID(),
          version: session.state.version,
          type: 'setting',
          payload: { field: 'logoUpdatedAt', value: null },
        });
      }
      replyJson(res, 200, { removed: true });
      return true;
    }

    res.writeHead(405, { Allow: 'GET, POST, DELETE' });
    res.end();
    return true;
  };
}
