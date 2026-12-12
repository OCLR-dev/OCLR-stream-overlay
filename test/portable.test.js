import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm, readdir, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { preparePortableData } from '../server/portable-data.js';
import { fixtureDataDir } from '../tools/packaging/portable-fixture.mjs';
import { simulationSession } from '../tools/tosu-simulator/fixture.js';
import { TosuSimulator } from '../tools/tosu-simulator/server.js';
import { calculationFixture } from './calculation-fixture.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const portProbe = createServer();
await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
const testPort = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
const base = `http://127.0.0.1:${testPort}`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
test('portable custom port binds the selected address and refuses occupied ports without touching data', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'oclr-custom-port-'));
  const app = join(temp, 'app');
  const build = 'c'.repeat(64);
  await packageAt(app, build);
  const dataDir = await fixtureDataDir(temp, 'data');
  const occupied = createServer((req, res) => res.end('other service'));
  await new Promise(resolve => occupied.listen(0, '127.0.0.1', resolve));
  const port = occupied.address().port;
  try {
    const blocked = launch(app, dataDir, port);
    assert.equal((await blocked.done)[0], 1);
    assert.match(blocked.error(), /端口.*占用/);
    await assert.rejects(access(join(dataDir, 'session.json')));
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'other service');
  } finally { await new Promise(resolve => occupied.close(resolve)); }
  for (let i = 0; i < 2; i++) {
    const running = launch(app, dataDir, port);
    try {
      await ready(running, build, `http://127.0.0.1:${port}`);
      for (const path of ['/control', '/overlay', '/showcase']) assert.equal((await fetch(`http://127.0.0.1:${port}${path}`)).status, 200);
    } finally { await running.stop(); }
  }
});
async function packageAt(dir, build, manifest = {}) {
  await mkdir(dir, { recursive: true });
  for (const name of ['server', 'src', 'dist']) await cp(join(root, name), join(dir, name), { recursive: true });
  await cp(join(root, 'node_modules/rosu-pp-js'), join(dir, 'node_modules/rosu-pp-js'), { recursive: true });
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  await writeFile(join(dir, 'portable-build.json'), JSON.stringify({ build, ...manifest }));
}
function launch(app, dataDir, port = testPort, entry = 'portable.js') {
  const child = spawn(process.execPath, [join(app, 'server', entry)], {
    cwd: tmpdir(), env: { ...process.env, OCLR_DATA_DIR: dataDir, OCLR_APP_PORT: String(port) }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const done = once(child, 'close');
  return { child, done, error: () => stderr, async stop() {
    if (!child.stdin.destroyed && child.exitCode === null && child.signalCode === null) child.stdin.end('shutdown\n');
    return done;
  } };
}
async function ready(running, build, address = base) {
  const { child, done, error } = running;
  for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const [code, signal] = await done;
      throw new Error(`Portable server exited before readiness (${signal ?? code}): ${error().trim() || 'no stderr'}`);
    }
    const value = await fetch(`${address}/api/health`, { signal: AbortSignal.timeout(1000) }).then(r => r.json()).catch(() => null);
    if (value?.ready && value.build === build && value.pid === child.pid) return value;
    await pause(100);
  }
  throw new Error(`Portable server did not become ready (pid ${child.pid}): ${error().trim() || 'no stderr'}`);
}

test('Custom-Match opens a blank profile and upgrades a profile seeded by an older template package', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'oclr-community-portable-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const app = join(directory, 'app');
  const newData = await fixtureDataDir(directory, 'new');
  const legacyData = await fixtureDataDir(directory, 'legacy');
  const generic = { build: 'd'.repeat(64), kind: 'custom-match', template: false };
  const legacy = { build: 'e'.repeat(64), kind: 'custom-match' };
  const manifestPath = join(app, 'portable-build.json');
  const templatePath = join(app, 'match-template.json');
  const launchCustom = dir => launch(app, dir, testPort, 'custom-portable.js');
  const savedSession = dir => readFile(join(dir, 'session.json'), 'utf8').then(JSON.parse);
  async function boot(dir, manifest, verify) {
    await writeFile(manifestPath, JSON.stringify(manifest));
    const running = launchCustom(dir);
    try {
      await ready(running, manifest.build);
      await verify(await savedSession(dir));
    } finally {
      assert.equal((await running.stop())[0], 0, running.error());
    }
  }

  await packageAt(app, generic.build, generic);
  await boot(newData, generic, session => {
    assert.equal(session.match.custom, true);
    assert.equal(session.match.title, '自定义赛事 · 待配置');
    assert.equal(session.match.bestOf, null);
    assert.equal(session.auto.wsUrl, null);
    assert.deepEqual(session.pool, []);
  });

  await writeFile(manifestPath, JSON.stringify({ ...legacy, template: true }));
  const missing = launchCustom(legacyData);
  assert.equal((await missing.done)[0], 1);
  assert.match(missing.error(), /match-template.json/);
  await assert.rejects(access(join(legacyData, 'session.json')), { code: 'ENOENT' });

  const template = JSON.parse(await readFile(join(root, 'configs/mp5-xronicle-swiss-2.json'), 'utf8'));
  await writeFile(templatePath, JSON.stringify(template));
  await boot(legacyData, legacy, session => assert.equal(session.match.title, template.title));
  const previous = await savedSession(legacyData);
  const staleTemplateData = await fixtureDataDir(directory, 'leftover-template');
  await boot(staleTemplateData, generic, session => {
    assert.equal(session.match.bestOf, null, 'a file left from an older install does not initialize the generic package');
    assert.deepEqual(session.pool, []);
  });
  await boot(legacyData, generic, session => {
    assert.equal(session.id, previous.id);
    assert.equal(session.match.bestOf, template.bestOf);
    assert.deepEqual(session.pool, previous.pool);
  });
});

test('portable lifecycle: selected address, Unicode paths, SSE, repeated launch, restart, update and data recovery', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'OCLR 中文 空格 '));
  const app = join(directory, '第一版 程序/app');
  const next = join(directory, '更新版 程序/app');
  const build = 'a'.repeat(64), nextBuild = 'b'.repeat(64);
  let running;
  try {
    const data = await fixtureDataDir(directory, '用户 数据');
    await packageAt(app, build);
    const calculator = await import(pathToFileURL(join(app, 'server/beatmap-calculation.js')));
    const calculated = await calculator.calculateBeatmap(calculationFixture(), 'HR');
    assert.equal(calculated.stars, null, 'this isolated fixture omits the optional native binding'); assert.ok(Math.abs(calculated.cs - 5.2) < .001);
    running = launch(app, data);
    const health = await ready(running, build);
    assert.equal(health.session, true);
    assert.equal(health.portable, true);
    assert.equal((await fetch(`${base}/api/config`).then(r => r.json())).tosuWsUrl, null);
    const initial = JSON.parse(await readFile(join(data, 'session.json'), 'utf8'));
    assert.equal((await fetch(`${base}/control`)).status, 200);
    assert.equal((await fetch(`${base}/overlay`)).status, 200);
    assert.equal((await fetch(`${base}/showcase`)).status, 200);
    assert.equal((await fetch(`${base}/api/showcase`)).status, 200, 'Showcase sees the session restored after HTTP startup');
    const controlAbort = new AbortController();
    const outputAbort = new AbortController();
    const [control, output] = await Promise.all([controlAbort, outputAbort].map(controller => fetch(`${base}/api/session/events`, { signal: controller.signal })));
    const controlReader = control.body.getReader(), outputReader = output.body.getReader();
    await controlReader.read(); await outputReader.read();
    const response = await fetch(`${base}/api/session/command`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: crypto.randomUUID(), version: initial.version, type: 'setting', payload: { field: 'title', value: '保留比赛与撤销' } }) });
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    assert.equal(snapshot.session.match.title, '保留比赛与撤销');
    assert.match(new TextDecoder().decode((await controlReader.read()).value), /保留比赛与撤销/);
    assert.match(new TextDecoder().decode((await outputReader.read()).value), /保留比赛与撤销/);
    controlAbort.abort(); // Equivalent to closing the controller connection.
    assert.equal((await fetch(`${base}/overlay`)).status, 200);
    const duplicate = launch(app, data);
    assert.equal((await duplicate.done)[0], 1);
    assert.match(duplicate.error(), /已在运行/);
    const poolResponse = await fetch(`${base}/api/session/command`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({
      id: crypto.randomUUID(), version: snapshot.session.version, type: 'setting',
      payload: { field: 'pool', value: [{ id: 'nm1', beatmapId: 101, setId: 42, mod: 'NM', label: 'NM1' }] },
    }) });
    assert.equal(poolResponse.status, 200);
    const cover = await fetch(`${base}/api/beatmaps/101/cover`, { redirect: 'manual' });
    assert.equal(cover.status, 302, 'portable artwork sees the restored session');
    assert.equal(cover.headers.get('location'), 'https://assets.ppy.sh/beatmaps/42/covers/cover.jpg');
    const saved = await readFile(join(data, 'session.json'), 'utf8');
    outputAbort.abort();
    assert.equal((await running.stop())[0], 0); running = null;
    running = launch(app, data); await ready(running, build);
    assert.equal(await readFile(join(data, 'session.json'), 'utf8'), saved);
    await running.stop(); running = null;
    await packageAt(next, nextBuild);
    running = launch(next, data); await ready(running, nextBuild);
    assert.equal(await readFile(join(data, 'session.json'), 'utf8'), saved);
    assert.equal(await readFile(join(data, 'backups', nextBuild, 'session.json'), 'utf8'), saved);
    const recovered = await fetch(`${base}/api/session`).then(r => r.json());
    assert.equal(recovered.session.id, initial.id);
    assert.equal(recovered.session.canUndo, true);
    assert.equal(recovered.session.match.title, '保留比赛与撤销');
    assert.equal((await fetch(`${base}/api/beatmaps/101/background`, { redirect: 'manual' })).status, 302);
    const initialize = await fetch(`${base}/api/session/command`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: crypto.randomUUID(), version: recovered.session.version, type: 'next-match' }) });
    assert.equal(initialize.status, 200);
    assert.equal((await fetch(`${base}/api/beatmaps/101/cover`, { redirect: 'manual' })).status, 404);
    assert.equal((await fetch(`${base}/api/health`).then(r => r.json())).ready, true);
    const initialized = await initialize.json();
    const undo = await fetch(`${base}/api/session/command`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: crypto.randomUUID(), version: initialized.session.version, type: 'undo' }) });
    assert.equal(undo.status, 200);
    assert.equal((await fetch(`${base}/api/beatmaps/101/cover`, { redirect: 'manual' })).status, 302);
    await t.test('switches tosu ports and disconnects when the launcher clears the setting', () => checkTosuPorts(running));
    await running.stop(); running = null;
    // Occupied output port must fail without creating data or moving to another port.
    const occupied = createServer((req, res) => res.end('unrelated service'));
    await new Promise((resolve, reject) => { occupied.once('error', reject); occupied.listen(testPort, '127.0.0.1', resolve); });
    try {
      const blockedData = await fixtureDataDir(directory, '不能创建');
      const blocked = launch(app, blockedData);
      assert.equal((await blocked.done)[0], 1);
      assert.match(blocked.error(), /端口.*占用/);
      await assert.rejects(access(blockedData));
      assert.equal(await fetch(base).then(r => r.text()), 'unrelated service');
    } finally { await new Promise(resolve => occupied.close(resolve)); }
    // Corrupt sessions are retained, not replaced by an empty match.
    await writeFile(join(data, 'session.json'), 'broken original');
    const bad = launch(app, data);
    assert.equal((await bad.done)[0], 1);
    assert.match(bad.error(), /原文件已保留/);
    assert.equal(await readFile(join(data, 'session.json'), 'utf8'), 'broken original');
  } finally {
    if (running) await running.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

async function checkTosuPorts(running) {
  const first = new TosuSimulator({ port: 0 });
  const second = new TosuSimulator({ port: 0 });
  try {
    await first.start();
    await second.start();
    first.set({ mapId: 710001 });
    second.set({ mapId: 710002 });
    const configUrl = async () => (await fetch(`${base}/api/config`).then(r => r.json())).tosuWsUrl;
    const live = async () => (await fetch(`${base}/api/session`).then(r => r.json())).live.tosu;
    async function until(check, message) {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) { if (await check()) return; await pause(40); }
      assert.fail(message);
    }
    const select = port => running.child.stdin.write(`tosu-port ${port}\n`);
    assert.equal(await configUrl(), null);
    select(first.port);
    await until(async () => (await live()).data?.beatmap.id === 710001, 'first tosu port never supplied game data');
    assert.equal(await configUrl(), first.wsUrl);
    select(second.port);
    await until(async () => (await live()).data?.beatmap.id === 710002 && first.clients.size === 0, 'did not retire the first socket and receive data at the new port');
    assert.equal(await configUrl(), second.wsUrl);
    select(0);
    await until(async () => (await live()).status === 'idle' && second.clients.size === 0, 'clearing the port did not end the connection');
    assert.equal(await configUrl(), null);
    assert.equal((await live()).data, null);
  } finally {
    for (const simulator of [first, second]) if (simulator.server.listening) await simulator.stop();
  }
}

test('legacy migration backs up complete state/archive, survives replacement and refuses invalid/conflicting data', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'oclr-migration-'));
  try {
    const old = join(directory, '.local'), data = join(directory, 'stable');
    await mkdir(join(old, 'archive'), { recursive: true });
    const state = simulationSession();
    state.match.title = '旧比赛完整保留';
    const bytes = JSON.stringify(state);
    await writeFile(join(old, 'session.json'), bytes);
    await writeFile(join(old, 'archive/previous.json'), bytes);
    const file = await preparePortableData(data, old);
    assert.equal(await readFile(file, 'utf8'), bytes);
    assert.equal(await readFile(join(data, 'archive/previous.json'), 'utf8'), bytes);
    assert.equal(await readFile(join(old, 'session.json'), 'utf8'), bytes);
    const backup = (await readdir(directory)).find(name => name.startsWith('.local-backup-'));
    assert.equal(await readFile(join(directory, backup, 'session.json'), 'utf8'), bytes);
    await writeFile(join(old, 'session.json'), 'corrupted old file');
    assert.equal(await preparePortableData(data, old), file);
    await assert.rejects(preparePortableData(join(directory, 'new-target'), old), /SESSION_RESTORE_FAILED/);
    await writeFile(join(old, 'session.json'), bytes);
    await mkdir(join(directory, 'conflict'));
    await assert.rejects(preparePortableData(join(directory, 'conflict'), old), /DATA_MIGRATION_CONFLICT/);
    assert.equal(await readFile(file, 'utf8'), bytes);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
