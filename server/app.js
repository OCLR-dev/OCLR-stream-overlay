import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamingSource } from './streaming.js';
import { streamingHttp } from './streaming-http.js';
import { sessionHttp } from './session/http.js';
import { PoolPreparation } from './pool-preparation.js';
import { createArtworkHandler } from './artwork.js';
import { createPlayerArtHandler } from './player-art.js';
import { createCustomAssetStore } from './custom-assets.js';
import { createCustomBundleStore } from './custom-bundle.js';
import { createCustomImportHandler } from './custom-import.js';
import { obsHttp } from './obs/http.js';
import { ShowcaseStore, showcaseHttp } from './showcase.js';
import { ShowcaseReplayList } from './showcase-replay-list.js';
import { parseLdcImportFile } from './session/ldc-s2.js';

const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
const UUID = '[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}';
const RESOURCES = [
  /^tournaments$/,
  new RegExp(`^tournaments/(${SLUG})$`),
  new RegExp(`^tournaments/(${SLUG})/(configuration|players|teams|competition|bracket|mappools)$`),
  new RegExp(`^tournaments/(${SLUG})/matches/(${UUID})$`),
];
const MODULES = ['index', 'oclr', 'tosu', 'broadcast'];
const MAX_BYTES = 2 * 1024 * 1024;
const UI_ROOT = fileURLToPath(new URL('../dist/', import.meta.url));
const UI_ASSET = /^\/assets\/[A-Za-z0-9_-]+\.(?:js|css|svg|webp|ico|md|woff2?)$/;
const UI_PAGES = ['/', '/index.html', '/overlay', '/control', '/showcase'];
const DESKTOP_ORIGIN = 'http://wails.localhost';
const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/vnd.microsoft.icon', '.md': 'text/markdown; charset=utf-8', '.woff': 'font/woff', '.woff2': 'font/woff2' };

// Serve only the generated index and flat, named Vite assets. Never fall back
// to the project directory, source files, .env files, or arbitrary SPA paths.
export async function serveUi(pathname, res, uiRoot = UI_ROOT, desktop = false) {
  if (!UI_PAGES.includes(pathname) && !UI_ASSET.test(pathname)) return false;
  const name = UI_ASSET.test(pathname) ? pathname.slice(1) : 'index.html';
  const filename = resolve(uiRoot, name);
  if (!filename.startsWith(resolve(uiRoot) + sep)) return false;
  try {
    const body = await readFile(filename);
    const extension = name.slice(name.lastIndexOf('.'));
    res.writeHead(200, {
      'Content-Type': name === 'index.html' ? 'text/html; charset=utf-8' : MIME[extension],
      'Cache-Control': name === 'index.html' ? 'no-store' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      ...(desktop ? { 'Content-Security-Policy': `frame-ancestors ${DESKTOP_ORIGIN}` } : {}),
    });
    res.end(body);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      fail(res, 500, 'UI_READ_FAILED');
      return true;
    }
    fail(res, 404, name === 'index.html' ? 'UI_BUILD_REQUIRED' : 'NOT_FOUND');
  }
  return true;
}

function reply(res, status, value, extra = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  });
  res.end(JSON.stringify(value));
}

function fail(res, status, code, headers) {
  reply(res, status, { error: { code } }, headers);
}

export function isAllowedResource(resource, searchParams) {
  if (!RESOURCES.some(pattern => pattern.test(resource))) return false;
  const collection = resource === 'tournaments' || resource.endsWith('/players');
  const allowed = collection ? ['q', 'page', 'pageSize', 'version'] :
    resource.endsWith('/mappools') ? ['poolId'] : [];
  const seen = new Set();
  for (const [key, value] of searchParams) {
    if (!allowed.includes(key) || seen.has(key) || value.length > 100) return false;
    if (key === 'poolId' && !new RegExp(`^${UUID}$`).test(value)) return false;
    if (['page', 'pageSize'].includes(key) && !/^[1-9][0-9]*$/.test(value)) return false;
    if (key === 'version' && !/^[a-f0-9]{64}$/.test(value)) return false;
    seen.add(key);
  }
  return true;
}

export async function readBoundedJson(response) {
  if (!response.body) throw new Error('INVALID_RESPONSE');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) throw new Error('RESOURCE_TOO_LARGE');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createOverlayServer(config, fetchImpl = fetch, uiRoot = UI_ROOT, session = null) {
  const showcase = new ShowcaseStore(config.session || session, { obs: () => config.obs, websiteEnabled: !config.customMatch });
  const beatmaps = new PoolPreparation({ fetchImpl });
  if (config.session || session) beatmaps.attach(config.session || session);
  const artwork = createArtworkHandler(config, fetchImpl, config.session || session, showcase, beatmaps);
  const playerArt = createPlayerArtHandler(fetchImpl);
  const customAssets = createCustomAssetStore();
  const customBundle = createCustomBundleStore();
  const customImport = createCustomImportHandler(customAssets, fetchImpl, customBundle);
  const streaming = config.customMatch ? null : new StreamingSource({ backend: config.backend || 'https://oclr.org', fetchImpl, readJson: readBoundedJson, notify: value => {
    const store = config.session || session;
    if (store) { store.live.streaming = value; store.emit(); }
    if (replays.connection !== streaming.showcaseConnection().connection) replays.emit();
  } });
  const replays = new ShowcaseReplayList(showcase, streaming, config.prepareShowcaseReplay, () => beatmaps.folders);
  showcase.onChange = () => { replays.sync(); replays.emit(); };
  const server = createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      // A failed image/API request must not terminate the broadcast service.
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) res.destroy();
      else fail(res, 500, 'REQUEST_FAILED');
    });
  });
  const handleRequest = async (req, res) => {
    // Local-only reads. Other origins cannot use this service as an authenticated proxy.
    const hosts = [`localhost:${config.port}`, `127.0.0.1:${config.port}`];
    const origins = hosts.map(host => `http://${host}`);
    if (!hosts.includes(req.headers.host) || (req.headers.origin && !origins.includes(req.headers.origin))) {
      return fail(res, 403, 'LOCAL_ORIGIN_REQUIRED');
    }
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch { return fail(res, 400, 'INVALID_REQUEST'); }
    const navigation = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate';
    const uiNavigation = navigation && req.headers['sec-fetch-dest'] === 'document' && UI_PAGES.includes(url.pathname);
    // The launcher can frame only these two pages. Their API requests are
    // same-origin with Node and still subject to the normal API guards.
    const desktop = navigation && req.headers['sec-fetch-dest'] === 'iframe' &&
      req.headers.referer === DESKTOP_ORIGIN + '/' &&
      ['/control', '/showcase'].includes(url.pathname) && url.search === '?desktop=1';
    if (req.headers['sec-fetch-site'] === 'cross-site' && !uiNavigation && !desktop) {
      return fail(res, 403, 'LOCAL_ORIGIN_REQUIRED');
    }
    const activeSession = config.session || session;
    if (config.runtime && !config.runtime.ready && url.pathname !== '/api/health') return fail(res, 503, 'STARTING');
    if (config.customMatch && (url.pathname.startsWith('/api/oclr/') || url.pathname === '/api/streaming' ||
        (url.pathname === '/control' && url.searchParams.has('desktop-login')))) return fail(res, 403, 'OCLR_DISABLED_CUSTOM_MATCH');
    showcase.attachSession(activeSession);
    if (await obsHttp(req, res, url, config.obs)) return;
    if (await showcaseHttp(req, res, url, showcase, streaming, replays)) return;
    if (streaming && await streamingHttp(req, res, url, streaming, activeSession)) return;
    if (await sessionHttp(req, res, url, activeSession)) return;
    if (url.pathname === '/api/ldc-s2/parse') {
      if (req.method !== 'POST') return fail(res, 405, 'METHOD_NOT_ALLOWED', { Allow: 'POST' });
      if (!config.customMatch) return fail(res, 403, 'LDC_S2_CUSTOM_MATCH_ONLY');
      if (req.headers.origin !== `http://${req.headers.host}` ||
          req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
        return fail(res, 403, 'SAME_ORIGIN_JSON_REQUIRED');
      }
      try {
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_BYTES) throw new Error('导入文件过大（最大 2 MiB）');
          chunks.push(chunk);
        }
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const dataset = parseLdcImportFile(payload?.content, { filename: typeof payload?.filename === 'string' ? payload.filename : '' });
        return reply(res, 200, { dataset });
      } catch (error) {
        const message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message : '参数文件解析失败，请确认使用 LDC S2 V3.1 HTML 或 JSON';
        return reply(res, 400, { error: { code: 'LDC_S2_PARSE_FAILED', message } });
      }
    }
    if (await customImport(req, res, url, activeSession)) return;
    if (await customAssets.httpHandler(req, res, url, activeSession)) return;
    if (await playerArt(req, res, url)) return;
    if (await artwork(req, res, url)) return;
    if (req.method !== 'GET') return fail(res, 405, 'READ_ONLY', { Allow: 'GET' });
    if (url.pathname === '/api/health') {
      return reply(res, 200, { project: 'oclr-stream-overlay', stage: 'operator-session', session: Boolean(activeSession),
        ...(config.runtime || {}), authorizedEdition: streaming?.authorizedEdition() ?? null });
    }
    if (await serveUi(url.pathname, res, uiRoot, desktop)) return;
    if (url.pathname === '/api/config') {
      return reply(res, 200, { oclrBaseUrl: '/api/oclr', tosuWsUrl: config.wsUrl, authMode: config.mode });
    }
    if (MODULES.some(name => url.pathname === `/src/${name}.js`)) {
      const body = await readFile(new URL(`../src/${url.pathname.split('/').pop()}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(body);
    }
    if (!url.pathname.startsWith('/api/oclr/')) return fail(res, 404, 'NOT_FOUND');
    const resource = url.pathname.slice('/api/oclr/'.length);
    if (!isAllowedResource(resource, url.searchParams)) return fail(res, 400, 'RESOURCE_NOT_ALLOWED');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const headers = { Accept: 'application/json', Origin: config.origin };
      if (config.key) headers.Authorization = `Bearer ${config.key}`;
      const upstream = await fetchImpl(`${config.backend}/api/v1/${resource}${url.search}`, {
        method: 'GET', headers, redirect: 'error', cache: 'no-store', signal: controller.signal,
      });
      const body = await readBoundedJson(upstream);
      if (!upstream.ok) {
        const code = body?.error?.code;
        const safeCode = typeof code === 'string' && /^[A-Z0-9_]{1,80}$/.test(code) ? code : 'UPSTREAM_ERROR';
        const retry = upstream.headers.get('retry-after');
        const retryHeaders = retry && /^\d+$/.test(retry) ? { 'Retry-After': retry } : {};
        return fail(res, upstream.status, safeCode, retryHeaders);
      }
      const version = upstream.headers.get('x-oclr-read-contract');
      if (!/^1\.(?:[1-9][0-9]*)\.[0-9]+$/.test(version || '')) return fail(res, 502, 'REMOTE_INCOMPATIBLE');
      if (!body || !Object.hasOwn(body, 'data') || body.meta?.apiVersion !== '1') {
        return fail(res, 502, 'INVALID_RESPONSE');
      }
      return reply(res, 200, body, { 'X-OCLR-Read-Contract': version });
    } catch (error) {
      return fail(res, 502, error.message === 'RESOURCE_TOO_LARGE' ? 'RESOURCE_TOO_LARGE' : 'UPSTREAM_UNAVAILABLE');
    } finally {
      clearTimeout(timeout);
    }
  };
  server.beatmaps = beatmaps;
  server.on('close', () => { beatmaps.close(); config.obs?.close(); replays.close(); streaming?.disconnect(); (config.session || session)?.close?.(); });
  return server;
}
