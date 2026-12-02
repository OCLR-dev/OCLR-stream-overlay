// Isolated synthetic browser regression; no credentials, real room, or OBS.
import { createOverlayServer } from '../../server/app.js';
import { newCustomSession } from '../../server/session/model.js';
import { SessionStore } from '../../server/session/store.js';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const rosterSourceRun = process.argv.includes('--roster-source');
const smallRosterRun = rosterSourceRun || process.argv.includes('--small-rosters');
const out = await mkdtemp(join(await realpath(tmpdir()), 'oclr-custom-roster-checks-'));
console.log('Writing browser results to', out);
const store = new SessionStore({ state: newCustomSession() });
const command = (type, payload = {}) => store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload });
const roster = (count, offset = 0) => Array.from({ length: count }, (_, i) => ({ name: i === 1 ? 'WWWWWWWWWWWWWWW' : `选手 ${i + 1}`, osuId: 1000 + offset + i, tier: i === count - 1 ? 100 : i }));
const teams = count => ({ a: { id: 'synthetic-a', name: '合成红队 · 完整名单测试', roster: roster(count) }, b: { id: 'synthetic-b', name: '合成蓝队', roster: roster(count, 100) } });
await command('continue-match', { startupChoice: store.startupChoice });
await command('setting', { field: 'title', value: '合成名单回归 · 非真实赛事' });
await command('setting', { field: 'stageName', value: '合成测试' });
await command('setting', { field: 'bestOf', value: 7 });
for (const [team, { name, roster }] of Object.entries(teams(8))) {
  await command('setting', { field: 'team-name', team, value: name });
  await command('setting', { field: 'roster', team, value: roster });
}
store.live.sources = { tosu: 'simulated', oclr: 'disabled-custom' };
const config = { port: 0, mode: 'custom', customMatch: true, wsUrl: '' };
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
  const shot = async name => { const { data } = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(join(out, name), Buffer.from(data, 'base64')); };
  captureFailure = () => shot('browser-failure.png');
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }] });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${config.port}/overlay` });
  await until(`document.body.dataset.sessionTransport && document.querySelectorAll('.waiting-player-card').length === 16`, 'shared overlay syncs');
  const report = { synthetic: true, mode: 'custom-match', environment: process.platform + ' / ' + process.version, checks: [], runtimeErrors: errors };
  const publish = async () => { store.state.version++; store.emit(); await wait(140); };
  const setLive = async (ipcState, players, status = 'live') => {
    store.live.tosu = { status, updatedAt: new Date().toISOString(), error: null, data: { beatmap: { id: null, title: null, difficulty: null, time: { current: null, firstObject: null, lastObject: null }, stats: null }, tourney: { ipcState, teams: { left: '合成红队', right: '合成蓝队' }, totalScore: { left: null, right: null }, chat: [], players } } };
    await publish();
  };
  const clients = () => [{ ipcId: 0, side: 'left', osuId: 1000, name: '当前队长' }, { ipcId: 2, side: 'left', osuId: 1002, name: '当前 T2' }, { ipcId: 4, side: 'right', osuId: 1100, name: '蓝队长' }, { ipcId: 5, side: 'right', osuId: 1101, name: '蓝 T1' }];
  await setLive(1, clients());
  for (const count of smallRosterRun ? [1, 2, 3, 4, 5, 6, 8, 12, 20] : [6, 8, 12, 20]) {
    store.state.match.teams = teams(count);
    for (const scene of ['waiting', 'mappool', 'roll']) {
      store.state.scene = scene; await publish();
      const root = `[data-scene-panel="${scene}"]`;
      const card = scene === 'waiting' ? '.waiting-player-card' : '.player-card';
      await until(`document.querySelectorAll('${root} ${card}').length === ${count * 2}`, `${scene} ${count}: complete squad renders`);
      const capturedMembers = 2 + Number(count >= 2) + Number(count >= 3);
      assert.equal(await evaluate(`document.querySelectorAll('${root} ${card}.is-present').length`), capturedMembers);
      const overflow = await evaluate(`([...document.querySelectorAll('${root} ${card}')].filter(e=>{const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();return r.left<p.left-1||r.right>p.right+1||r.top<p.top-1||r.bottom>p.bottom+1||r.height<10}).length)`);
      assert.equal(overflow, 0, `${scene} ${count} cards remain inside roster bounds`);
      if (scene === 'waiting') {
        const badges = await evaluate(`([...document.querySelectorAll('${root} .waiting-player-meta .roster-player-badge')].map(badge=>{
          const card=badge.closest('.waiting-player-card'), name=card.querySelector('.waiting-player-name').getBoundingClientRect(),
            meta=badge.parentElement.getBoundingClientRect(), bounds=card.getBoundingClientRect();
          return {below:meta.top>=name.bottom-1,inside:meta.bottom<=bounds.bottom+1};
        }))`);
        assert.equal(badges.length, count * 2);
        assert.ok(badges.every(badge=>badge.below&&badge.inside), `${scene} ${count}: Captain/Tier is on the second line`);
      } else {
        const cards = await evaluate(`([...document.querySelectorAll('${root} .player-card')].map(card=>{
          const name=card.querySelector('.player-roster-id'),text=name.firstElementChild,top=card.querySelector('.player-roster-top'),
            badge=top.querySelector('.roster-player-badge'),avatar=top.querySelector('.player-avatar');
          const bounds=card.getBoundingClientRect(),r=name.getBoundingClientRect(),a=avatar.getBoundingClientRect(),b=badge?.getBoundingClientRect();
          return {font:getComputedStyle(text).fontSize,text:text.textContent,full:text.getBoundingClientRect().width<=r.width,
            secondRow:a.bottom<=r.top&&(!b||(b.bottom<=r.top&&a.right<=b.left)),
            inside:a.top>=bounds.top&&r.bottom<=bounds.bottom,captain:badge?.textContent==='Captain'};
        }))`);
        assert.ok(cards.every(card => card.font === '12px' && card.full && card.secondRow && card.inside), `${scene} ${count}: avatar and Tier above a full, fixed-size ID`);
        assert.equal(cards.filter(card => card.captain).length, count > 1 ? 2 : 0);
        if (count > 1) assert.equal(cards.filter(card => card.text === 'WWWWWWWWWWWWWWW').length, 2);
        assert.equal(await evaluate(`document.querySelector('${root} .roster-grid').dataset.layout`), count <= 4 ? 'cards' : 'strips');
        if (count <= 4) {
          const geometry = await evaluate(`([...document.querySelectorAll('${root} .player-card')].map(e=>{const r=e.getBoundingClientRect(),a=e.querySelector('.player-avatar').getBoundingClientRect(),n=e.querySelector('.player-roster-id').getBoundingClientRect();return {square:Math.abs(r.width-r.height)<1,limited:r.width<=128.1,gap:n.top-a.bottom,centered:Math.abs(e.querySelector('.player-roster-top').getBoundingClientRect().x+e.querySelector('.player-roster-top').getBoundingClientRect().width/2-r.x-r.width/2)<1}}))`);
          assert.ok(geometry.every(g => g.square && g.limited && Math.abs(g.gap-8)<1 && g.centered), `${scene} ${count}: square cards up to 128px, centered first row with 8px text gap`);
          const before = await evaluate(`([...document.querySelectorAll('${root} .player-card')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]}))`);
          await setLive(1, []);
          assert.deepEqual(await evaluate(`([...document.querySelectorAll('${root} .player-card')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]}))`), before, 'room presence never changes card geometry');
          await setLive(1, clients());
        }
      }
      report.checks.push({ scene, membersPerTeam: count, capturedMembers, cardsInsideBounds: true, tierAlignment: scene === 'waiting' ? 'below-name' : 'above-name' });
      if (smallRosterRun ? scene === 'mappool' && [1, 2, 3, 4, 5, 8].includes(count) : (scene === 'waiting' && [6, 8, 20].includes(count)) || (scene === 'mappool' && [8, 20].includes(count))) await shot(`${scene}-${count}.png`);
    }
  }
  if (smallRosterRun) {
    for (const [left, right] of [[3, 8], [4, 5], [1, 4]]) {
      store.state.match.teams = { a: teams(left).a, b: teams(right).b };
      store.state.match.mode = '3v3'; store.state.scene = 'roll'; await publish();
      for (const [team, count] of [['a', left], ['b', right]]) {
        const selector = `[data-scene-panel="roll"] .roster-grid[data-roster="${team}"]`;
        assert.equal(await evaluate(`document.querySelector('${selector}').dataset.layout`), count <= 4 ? 'cards' : 'strips');
        assert.equal(await evaluate(`document.querySelectorAll('${selector} .player-card').length`), count);
        assert.ok(await evaluate(`([...document.querySelectorAll('${selector} .player-card')].every(e=>{const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();return r.left>=p.left-1&&r.right<=p.right+1&&r.top>=p.top-1&&r.bottom<=p.bottom+1}))`));
      }
      report.checks.push({ scene: 'roll', mixedSquads: [left, right], mode: '3v3', independentLayoutsInsideBounds: true });
      if (left === 3) await shot('roll-mixed-3-8.png');
    }
    for (const count of [1, 2, 3, 4]) {
      store.state.match.teams = teams(count);
      for (const team of Object.values(store.state.match.teams)) {
        team.roster = team.roster.map((player, i) => ({ ...player, tier: null, osuId: i === 0 ? null : player.osuId }));
      }
      store.state.scene = 'mappool'; await publish();
      const root = '[data-scene-panel="mappool"]';
      assert.equal(await evaluate(`document.querySelectorAll('${root} .roster-player-badge').length`), 0);
      assert.ok(await evaluate(`([...document.querySelectorAll('${root} .player-card')].every(e=>{const r=e.getBoundingClientRect(),a=e.querySelector('.player-avatar').getBoundingClientRect(),n=e.querySelector('.player-roster-id').getBoundingClientRect(),img=e.querySelector('img.player-avatar'),i=img?.getBoundingClientRect();return Math.abs(r.width-r.height)<1&&r.width<=128.1&&a.height>0&&Math.abs(n.top-a.bottom-8)<1&&Math.abs(a.x+a.width/2-r.x-r.width/2)<1&&(!i||(Math.abs(i.x-a.x)<1&&Math.abs(i.y-a.y)<1))}))`), `no Tier ${count}: same 8px text gap, fallback and image share one avatar cell`);
      report.checks.push({ scene: 'mappool', membersPerTeam: count, tier: null, avatarTextGap: 8, squareCardsUpTo128px: true, fallbackAndImageShareCell: true });
      if (count === 3) await shot('mappool-3-no-tier.png');
    }
    store.state.match.mode = '4v4';
  }
  for (const count of [6, 8, 20]) for (const winner of [null, 'a', 'b']) {
    store.state.match.teams = teams(count); store.state.scene = 'victory'; store.state.winner = winner;
    await publish();
    const card = winner ? '.victory-player-card' : '.victory-dual-card';
    const expected = count * (winner ? 1 : 2);
    await until(`document.querySelectorAll('${card}').length === ${expected}`, `Winner ${winner} ${count}: full squad`);
    assert.equal(await evaluate(`document.querySelectorAll('${card}.is-present').length`), winner ? 2 : 4);
    const aligned = await evaluate(`([...document.querySelectorAll('${card} .roster-player-badge')].every(e=>{const n=e.closest('${card}').querySelector('.roster-player-name').getBoundingClientRect(),b=e.getBoundingClientRect();return b.top>=n.bottom-1}))`);
    assert.ok(aligned, `Winner ${winner} ${count} Tier position`);
    if (!winner) {
      const grids = await evaluate(`([...document.querySelectorAll('.victory-dual-grid')].map(grid=>{const style=getComputedStyle(grid);return {cols:style.gridTemplateColumns.split(' ').length,rows:style.gridTemplateRows.split(' ').length}}))`);
      assert.deepEqual(grids, Array(2).fill({ cols: 2, rows: Math.max(4, Math.ceil(count / 2)) }));
    }
    const overflow = await evaluate(`([...document.querySelectorAll('${card}')].some(e=>{const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();return r.left<p.left-1||r.right>p.right+1||r.top<p.top-1||r.bottom>p.bottom+1||r.bottom>900}))`);
    assert.equal(overflow, false, `Winner ${winner} ${count} stays inside stage`);
    if (count === 20 && winner !== 'b') await shot(`winner-${winner || 'pending'}-${count}.png`);
    await setLive(1, clients(), 'stale');
    assert.equal(await evaluate(`document.querySelectorAll('${card}.is-present').length`), 0);
    await setLive(1, clients());
    report.checks.push({ scene: 'victory', winner, membersPerTeam: count, completeSquad: true, tierAlignment: true, staleClearsHighlights: true });
  }
  store.state.winner = null;
  if (rosterSourceRun) {
    store.state.match.mode = '4v4';
    for (const scene of ['waiting', 'mappool', 'roll', 'victory']) {
      store.state.scene = scene;
      const card = scene === 'waiting' ? '.waiting-player-card' : scene === 'victory' ? '.victory-dual-card' : '.player-card';
      const readCards = team => evaluate(`([...document.querySelectorAll('[data-scene-panel="${scene}"] ${card}[data-team="${team}"]')].map(e=>({name:e.querySelector('.waiting-player-name,.victory-dual-name,.player-roster-id').title,uid:e.querySelector('img.player-avatar')?.getAttribute('src').split('/').pop()||null,present:e.classList.contains('is-present'),tier:!!e.querySelector('.roster-player-badge')})))`);
      store.state.match.teams = teams(20);
      await setLive(1, clients());
      for (const [team, offset] of [['a', 0], ['b', 100]]) {
        const cards = await readCards(team);
        assert.deepEqual(cards.map(p => p.name), roster(20, offset).map(p => p.name), `${scene}: saved full squad is never replaced by live aliases`);
        assert.equal(cards.filter(p => p.present).length, 2);
        assert.ok(cards.every(p => p.tier));
      }
      report.checks.push({ scene, savedSource: 'manual', allTwentyMembersPreserved: true });

      store.state.match.teams = teams(0);
      await setLive(1, [...clients().reverse(), { ipcId: 1, side: 'left', osuId: 1000, name: '重复观测' }, { ipcId: 6, side: null, osuId: 9999, name: '未知侧' }]);
      for (const [team, ids, names] of [['a', ['1000', '1002'], ['当前队长', '当前 T2']], ['b', ['1100', '1101'], ['蓝队长', '蓝 T1']]]) {
        const cards = await readCards(team);
        assert.deepEqual(cards.map(p => p.uid), ids, `${scene}: empty squad falls back to unique players on its own side in IPC order`);
        assert.deepEqual(cards.map(p => p.name), names);
        assert.ok(cards.every(p => p.present && !p.tier));
      }
      report.checks.push({ scene, noSavedLists: true, currentPlayersOnly: true, sidesAndIpcOrder: true, noDuplicateUidOrInferredTier: true });
      if (scene === 'mappool') await shot('mappool-live-fallback.png');

      await setLive(1, clients(), 'stale');
      for (const team of ['a', 'b']) {
        const cards = await readCards(team);
        assert.equal(cards.length, scene === 'victory' ? 0 : 4);
        assert.ok(cards.every(p => !p.present && p.uid === null && !p.tier));
      }
      report.checks.push({ scene, staleClearsFallback: true, placeholdersNotTreatedAsRealMembers: true });

      store.state.match.teams.a.roster = [{ name: '仅姓名手工队员', osuId: null, tier: 2 }];
      await setLive(1, clients());
      assert.deepEqual(await readCards('a'), [{ name: '仅姓名手工队员', uid: null, present: false, tier: true }]);
      assert.deepEqual((await readCards('b')).map(p => p.uid), ['1100', '1101']);
      report.checks.push({ scene, nameOnlyManualListWins: true, otherTeamUsesLiveFallback: true });
      if (scene === 'mappool') await shot('mappool-mixed-sources.png');

      await setLive(1, clients(), 'stale');
      assert.deepEqual(await readCards('a'), [{ name: '仅姓名手工队员', uid: null, present: false, tier: true }]);
      assert.equal((await readCards('b')).filter(p => p.uid !== null).length, 0);
      report.checks.push({ scene, stalePreservesManualList: true, staleRemovesOtherTeamLiveFallback: true });

      store.state.match.teams = teams(0);
      await setLive(1, [{ ipcId: 0, side: 'left', osuId: 2000, name: '替换后选手' }]);
      assert.deepEqual(await readCards('a'), [{ name: '替换后选手', uid: '2000', present: true, tier: false }]);
      assert.equal((await readCards('b')).filter(p => p.uid !== null).length, 0);
      await setLive(1, []);
      for (const team of ['a', 'b']) assert.equal((await readCards(team)).filter(p => p.uid !== null).length, 0);
      report.checks.push({ scene, replacementFrameUsesOnlyCurrentPlayers: true, emptyFrameClearsFallback: true });
    }
  }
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
  store.state.scene = 'waiting'; store.state.ex.team = null; store.state.ready.a = false; store.state.arrived.a = false; await publish();
  await send('Page.navigate', { url: `http://127.0.0.1:${config.port}/control` });
  const readySelector = '.operator-team-status[data-team="a"] input[type="checkbox"]';
  await until(`document.querySelector('${readySelector}') && !document.querySelector('${readySelector}').disabled`, 'ready checkbox available');
  await evaluate(`document.querySelector('${readySelector}').click()`);
  for (let i = 0; i < 100 && !store.state.ready.a; i++) await wait(50);
  assert.equal(store.state.ready.a, true);
  assert.equal(store.state.arrived.a, false, 'ready UI does not rewrite legacy arrival');
  assert.equal(await evaluate(`document.body.textContent.includes('已到场')`), false, 'no manual arrival UI');
  report.checks.push({ readyCheckboxSubmitsIndependentCommand: true });
  await writeFile(join(out, 'browser-checks.json'), JSON.stringify(report, null, 2) + '\n');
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
