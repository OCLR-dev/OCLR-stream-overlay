// Isolated synthetic browser regression; no credentials, real room, or OBS.
import { createOverlayServer } from '../../server/app.js';
import { SessionStore } from '../../server/session/store.js';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const out = fileURLToPath(new URL('../../docs/verification/roster-presence/', import.meta.url));
const store = new SessionStore();
const command = (type, payload = {}) => store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload });
const roster = (count, offset = 0) => Array.from({ length: count }, (_, i) => ({ name: i === 1 ? 'Very_Long_Username_名字测试' : `选手 ${i + 1}`, osuId: 1000 + offset + i, tier: i === count - 1 ? 100 : i }));
const teams = count => ({ a: { id: 'synthetic-a', name: '合成红队 · 完整名单测试', roster: roster(count) }, b: { id: 'synthetic-b', name: '合成蓝队', roster: roster(count, 100) } });
await command('setup', { title: '合成名单回归 · 非真实赛事', stage: 'group', mode: '4v4', source: '4x3', teams: teams(8), pool: [] });
const config = { port: 0, backend: 'https://oclr.org', wsUrl: null };
const server = createOverlayServer(config, async () => new Response('', { status: 404 }), undefined, store);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); config.port = server.address().port;
const profilePrefix = join(await realpath(tmpdir()), 'oclr-roster-chrome-');
const profile = await mkdtemp(profilePrefix);
const chrome = spawn(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let chromeLog = '';
chrome.stderr.on('data', chunk => { chromeLog += chunk.toString(); });
const chromeClosed = once(chrome, 'exit');
let ws;
let captureFailure;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  await mkdir(out, { recursive: true });
  let devtools;
  for (let i = 0; i < 80; i++) {
    devtools = await readFile(profile + '/DevToolsActivePort', 'utf8').catch(() => null);
    if (devtools) break;
    await wait(100);
  }
  assert.ok(devtools, 'Chrome starts: ' + chromeLog);
  console.log('Chrome ready; connecting CDP');
  const port = devtools.split('\n')[0];
  const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json());
  ws = new WebSocket(target.webSocketDebuggerUrl); await once(ws, 'open');
  let seq = 0; const pending = new Map(); const errors = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 10000);
    pending.set(id, { resolve: value => { clearTimeout(timeout); resolve(value); }, reject: error => { clearTimeout(timeout); reject(error); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const image = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#543970"/><circle cx="150" cy="112" r="56" fill="#c5a5db"/><path d="M45 300a105 105 0 0 1 210 0" fill="#c5a5db"/></svg>').toString('base64');
  ws.addEventListener('message', event => {
    const m = JSON.parse(event.data), p = pending.get(m.id);
    if (p) { pending.delete(m.id); m.error ? p.reject(m.error) : p.resolve(m.result); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
    if (m.method === 'Fetch.requestPaused') void send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/svg+xml' }], body: image }).catch(e => errors.push(String(e)));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const until = async (expression, label) => {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await wait(50); }
    assert.fail(label);
  };
  const shot = async name => { const { data } = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(out + name, Buffer.from(data, 'base64')); };
  captureFailure = () => shot('browser-failure.png');
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }] });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${config.port}/overlay` });
  await until(`document.body.dataset.sessionTransport && document.querySelectorAll('.waiting-player-card').length === 16`, 'shared overlay syncs');
  const report = { synthetic: true, environment: process.platform + ' / ' + process.version, checks: [], runtimeErrors: errors };
  const publish = async () => { store.state.version++; store.emit(); await wait(140); };
  const setLive = async (ipcState, players, status = 'live') => {
    store.live.tosu = { status, updatedAt: new Date().toISOString(), error: null, data: { beatmap: { id: null, title: null, difficulty: null, time: { current: null, firstObject: null, lastObject: null }, stats: null }, tourney: { ipcState, teams: { left: '合成红队', right: '合成蓝队' }, totalScore: { left: null, right: null }, chat: [], players } } };
    await publish();
  };
  const clients = () => [{ ipcId: 0, side: 'left', osuId: 1000, name: '当前队长' }, { ipcId: 2, side: 'left', osuId: 1002, name: '当前 T2' }, { ipcId: 4, side: 'right', osuId: 1100, name: '蓝队长' }, { ipcId: 5, side: 'right', osuId: 1101, name: '蓝 T1' }];
  await setLive(1, clients());
  for (const count of [6, 8, 12, 20]) {
    store.state.match.teams = teams(count);
    for (const scene of ['waiting', 'mappool', 'roll']) {
      store.state.scene = scene; await publish();
      const root = `[data-scene-panel="${scene}"]`;
      const card = scene === 'waiting' ? '.waiting-player-card' : '.player-card';
      await until(`document.querySelectorAll('${root} ${card}').length === ${count * 2}`, `${scene} ${count}: complete squad renders`);
      assert.equal(await evaluate(`document.querySelectorAll('${root} ${card}.is-present').length`), 4);
      const overflow = await evaluate(`([...document.querySelectorAll('${root} ${card}')].filter(e=>{const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();return r.left<p.left-1||r.right>p.right+1||r.top<p.top-1||r.bottom>p.bottom+1||r.height<10}).length)`);
      assert.equal(overflow, 0, `${scene} ${count} cards remain inside roster bounds`);
      const alignments = await evaluate(`([...document.querySelectorAll('${root} .roster-player-badge')].map(e=>{const n=e.parentElement.querySelector('.waiting-player-name').getBoundingClientRect(), b=e.getBoundingClientRect();return {left:b.right<=n.left+1,below:b.top>=n.bottom-1}}))`);
      assert.ok(alignments.every(a => count >= 7 ? a.left : a.below), `${scene} ${count} Tier position`);
      report.checks.push({ scene, membersPerTeam: count, capturedMembers: 4, cardsInsideBounds: true, tierAlignment: count >= 7 ? 'left-of-name' : 'below-name' });
      if ((scene === 'waiting' && [6, 8, 20].includes(count)) || (scene === 'mappool' && [8, 20].includes(count))) await shot(`${scene}-${count}.png`);
    }
  }
  for (const count of [6, 8, 20]) for (const winner of [null, 'a', 'b']) {
    store.state.match.teams = teams(count); store.state.scene = 'victory'; store.state.winner = winner;
    await publish();
    const card = winner ? '.victory-player-card' : '.victory-dual-card';
    const expected = count * (winner ? 1 : 2);
    await until(`document.querySelectorAll('${card}').length === ${expected}`, `Winner ${winner} ${count}: full squad`);
    assert.equal(await evaluate(`document.querySelectorAll('${card}.is-present').length`), winner ? 2 : 4);
    const aligned = await evaluate(`([...document.querySelectorAll('${card} .roster-player-badge')].every(e=>{const n=e.parentElement.querySelector('.victory-player-name,.victory-dual-name').getBoundingClientRect(),b=e.getBoundingClientRect();return ${count >= 7} ? b.right<=n.left+1 : b.top>=n.bottom-1}))`);
    assert.ok(aligned, `Winner ${winner} ${count} Tier position`);
    const overflow = await evaluate(`([...document.querySelectorAll('${card}')].some(e=>{const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();return r.left<p.left-1||r.right>p.right+1||r.top<p.top-1||r.bottom>p.bottom+1||r.bottom>900}))`);
    assert.equal(overflow, false, `Winner ${winner} ${count} stays inside stage`);
    if (count === 20 && winner !== 'b') await shot(`winner-${winner || 'pending'}-${count}.png`);
    await setLive(1, clients(), 'stale');
    assert.equal(await evaluate(`document.querySelectorAll('${card}.is-present').length`), 0);
    await setLive(1, clients());
    report.checks.push({ scene: 'victory', winner, membersPerTeam: count, completeSquad: true, tierAlignment: true, staleClearsHighlights: true });
  }
  store.state.winner = null;
  store.state.match.teams = teams(8); store.state.scene = 'playing';
  const captures = `([...document.querySelectorAll('[data-playfield] [data-game-capture]')].map(e=>{const r=e.getBoundingClientRect();return {id:e.getAttribute('data-game-capture'),x:r.x,y:r.y,w:r.width,h:r.height}}))`;
  for (const mode of ['3v3', '4v4']) for (const source of ['4x3', '16x9']) for (const ex of [null, 'a']) {
    store.state.match.mode = mode; store.state.match.source = source; store.state.ex.team = ex;
    const regular = Number.parseInt(mode), count = regular - Number(!!ex);
    const current = clients().map((p, i) => i >= 2 ? { ...p, ipcId: regular + i - 2 } : p);
    await setLive(3, current);
    const before = await evaluate(captures);
    assert.equal(before.length, count * 2);
    assert.equal(await evaluate(`document.querySelectorAll('.playing-rosters .player-card').length`), count * 2);
    assert.equal(await evaluate(`document.querySelectorAll('.playing-rosters .player-card:not(.is-present) .waiting-player-name[title="未知"]').length`), count * 2 - current.filter(p => p.ipcId % regular < count).length);
    const outside = await evaluate(`([...document.querySelectorAll('.playing-rosters .player-card')].some(e=>{const r=e.getBoundingClientRect();return r.y<900||r.bottom>976||r.x<460||r.right>1460}))`);
    assert.equal(outside, false);
    await evaluate(`window.rosterCaptureNodes = [...document.querySelectorAll('[data-playfield] [data-game-capture]')]`);
    await setLive(4, current.map((p, i) => ({ ...p, osuId: p.osuId + 10, name: '替换选手 ' + i })));
    assert.deepEqual(await evaluate(captures), before);
    assert.equal(await evaluate(`document.querySelectorAll('.playing-rosters .is-present .waiting-player-name[title^="替换选手"]').length`), current.filter(p => p.ipcId % regular < count).length);
    assert.equal(await evaluate(`document.querySelectorAll('.playing-rosters .roster-player-badge').length`), 0, 'unregistered substitutes never inherit Tier by slot');
    assert.equal(await evaluate(`window.rosterCaptureNodes.every((e,i)=>e === document.querySelectorAll('[data-playfield] [data-game-capture]')[i])`), true);
    report.checks.push({ mode, source, ex: !!ex, occupiedSlots: current.filter(p => p.ipcId % regular < count).length, captureGeometryAndNodesStableInRanking: true });
    if (mode === '4v4' && !ex) await shot(`playing-${source}.png`);
  }
  await setLive(1, []);
  assert.equal(await evaluate(`document.querySelectorAll('.playing-rosters .is-present, .waiting-player-card.is-present').length`), 0);
  await setLive(1, clients(), 'stale');
  assert.equal(await evaluate(`document.querySelectorAll('.playing-rosters .is-present, .waiting-player-card.is-present').length`), 0);
  assert.deepEqual(errors, []);
  report.checks.push({ missingFrameClearsIdentity: true, staleSourceClearsHighlights: true });
  store.state.scene = 'waiting'; store.state.ex.team = null; store.state.ready.a = false; store.state.arrived.a = true; await publish();
  await send('Page.navigate', { url: `http://127.0.0.1:${config.port}/control` });
  const readySelector = '.operator-team-status[data-team="a"] input[type="checkbox"]';
  await until(`document.querySelector('${readySelector}') && !document.querySelector('${readySelector}').disabled`, 'ready checkbox available');
  await evaluate(`document.querySelector('${readySelector}').click()`);
  for (let i = 0; i < 100 && !store.state.ready.a; i++) await wait(50);
  assert.equal(store.state.ready.a, true);
  assert.equal(store.state.arrived.a, true, 'ready UI does not rewrite legacy arrival');
  assert.equal(await evaluate(`document.body.textContent.includes('已到场')`), false, 'no manual arrival UI');
  report.checks.push({ readyCheckboxSubmitsIndependentCommand: true });
  await writeFile(out + 'browser-checks.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, checks: report.checks.length, out }));
} catch (error) {
  await captureFailure?.().catch(() => {});
  console.error(chromeLog);
  throw error;
} finally {
  console.log('Closing isolated browser and server');
  ws?.close();
  if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGTERM');
  await chromeClosed;
  store.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  // Verify the exact generated temporary directory before deleting it.
  assert.equal(await realpath(profile), resolve(profile));
  assert.ok(profile.startsWith(profilePrefix) && profile.length > profilePrefix.length);
  await rm(profile, { recursive: true, force: true });
}
