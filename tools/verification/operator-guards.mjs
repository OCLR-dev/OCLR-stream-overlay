// After npm run build, run with Playwright available on NODE_PATH and Chrome installed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import test from 'node:test';
import { createOverlayServer } from '../../server/app.js';
import { SessionStore } from '../../server/session/store.js';

const { chromium } = createRequire(import.meta.url)('playwright');

test('operator keyboard and result guards in /control', async t => {
  const store = new SessionStore();
  const command = (type, payload) => store.command({ id: crypto.randomUUID(), version: store.state.version, type, payload });
  const pool = [1, 2].map(n => ({ id: 'nm' + n, label: 'NM' + n, mod: 'NM', beatmapId: 100 + n, title: 'Test ' + n }));
  await command('import-streaming', {
    title: 'Showmatch', stage: 'exhibition', mode: '1v1', source: '4x3', pool,
    teams: { a: { name: 'Red', roster: [] }, b: { name: 'Blue', roster: [] } },
    exhibition: { roundName: 'Showmatch', series: { type: 'fixed_maps', count: 3, allowDraw: true },
      tiedMapPolicy: 'count_as_draw', autoResults: false },
  });
  const config = { port: 0, backend: 'https://oclr.org', wsUrl: null };
  const server = createOverlayServer(config, async () => new Response('', { status: 404 }), undefined, store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  config.port = server.address().port;
  t.after(() => { store.close(); server.close(); });
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const requests = [];
  page.on('request', req => {
    if (req.url().endsWith('/api/session/command')) requests.push(req.postDataJSON());
  });
  await page.goto(`http://127.0.0.1:${config.port}/control`);
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = page.locator('dialog[open]');
  const press = key => page.keyboard.press(key);
  const submit = async (trigger, type) => {
    const response = page.waitForResponse(r => r.url().endsWith('/api/session/command'));
    await trigger();
    const res = await response;
    assert.equal(res.request().postDataJSON().type, type);
    assert.equal(res.ok(), true, await res.text());
    await page.locator('.quick-win.a:enabled').waitFor();
  };
  const blocked = async (extra = {}) => {
    const prevented = await page.evaluate(extra => !window.dispatchEvent(new KeyboardEvent('keydown', {
      key: '5', code: 'Digit5', altKey: true, cancelable: true, ...extra,
    })), extra);
    assert.equal(prevented, false);
  };
  const prompt = async (trigger, text) => {
    const count = requests.length;
    await trigger.click();
    await dialog.waitFor();
    assert.match(await dialog.innerText(), text);
    assert.equal(await dialog.locator(':focus').innerText(), '取消');
    assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().right <= innerWidth));
    await blocked();
    assert.equal(requests.length, count);
  };

  await page.locator('.quick-win.a:enabled').waitFor();
  await blocked({ shiftKey: true });
  await blocked({ repeat: true });
  await button('比赛配置').click();
  await blocked();
  await button('查看维护详情').click();
  await blocked();
  await button('比赛现场').click();
  await page.locator('.btn-pause').click();
  await page.locator('.pause-picker').waitFor();
  await blocked();
  await press('Escape');
  const card = page.locator('.map-card').first();
  for (const key of ['Enter', 'Space']) {
    await card.locator('.card-more').press(key);
    await page.locator('.popover').waitFor();
    await blocked();
    await press('Escape');
    await page.locator('.popover').waitFor({ state: 'hidden' });
  }
  assert.equal(requests.length, 0);
  await submit(() => press('Alt+2'), 'display');
  for (const key of ['Enter', 'Space']) {
    await submit(() => card.press(key), 'apply-pool-action');
  }
  const frame = ipcState => store.frame({
    beatmap: { id: 101, title: 'Test 1' },
    tourney: { ipcState, teams: { left: 'Red', right: 'Blue' }, totalScore: { left: 100, right: 90 }, players: [] },
  });
  await submit(() => page.locator('.quick-win.a').click(), 'record-map-result');
  await prompt(button('重赛本图'), /重赛/);
  await command('record-map-result', { entryId: 'nm2', winner: 'b' });
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(store.state.mapResults.length, 2);
  await command('delete-map-result', { id: store.state.mapResults[1].id });
  await command('delete-map-result', { id: store.state.mapResults[0].id });
  await frame(1);
  await page.getByText('大厅准备', { exact: true }).waitFor();
  await submit(() => page.locator('.quick-win.b').click(), 'record-map-result');
  await command('delete-map-result', { id: store.state.mapResults[0].id });
  await frame(3);
  await page.locator('.live-pills .pill.live').waitFor();
  for (const [selector, result] of [['.quick-win.a', /Red/], ['.quick-win.b', /Blue/], ['.draw-row button', /平局/]]) {
    await prompt(page.locator(selector), result);
    await press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(store.state.mapResults.length, 0);
  }
  await prompt(page.locator('.quick-win.a'), /Playing/);
  const confirm = () => dialog.locator('[type=submit]').click();
  await submit(confirm, 'record-map-result');
  assert.equal(store.state.mapResults[0].winner, 'a');
  await card.locator('.card-more').click();
  await prompt(button('清除该图全部状态'), /清除全部状态/);
  await press('Escape');
  await prompt(button('重赛本图'), /NM1/);
  await submit(confirm, 'replay-last-map');
  await frame(4);
  await page.locator('.live-pills .pill.ranking').waitFor();
  await submit(() => page.locator('.quick-win.b').click(), 'record-map-result');
  await prompt(button('删除本局战报'), /NM1/);
  await press('Escape');
  await page.locator('#ws-tab-recap').click();
  await prompt(page.locator('.recap-row .btn-danger-ghost'), /NM1/);
  await submit(confirm, 'delete-map-result');
  assert.equal(store.state.mapResults.length, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await prompt(button('直接判蓝方 Winner'), /Blue.*Winner/);
  await press('Escape');
  assert.equal(store.state.winnerConfirmed, false);
  await prompt(button('直接判红方 Winner'), /Red.*Winner/);
  await submit(confirm, 'winner');
  assert.equal(store.state.winner, 'a');
  assert.equal(store.state.scene, 'victory');
  assert.deepEqual(errors, []);
});
