import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ObsController } from '../server/obs/controller.js';
import { capture, exPositions, legacyPresetScenes, presetScenes, slots } from '../server/obs/presets.js';
import { legacyShowcaseScene, showcaseScene } from '../server/obs/showcase.js';
import { SessionStore } from '../server/session/store.js';
import { stableReplayClient, stageReplayFile } from '../server/showcase-replay-files.js';
import { clientWindow, Studio } from './obs-fixture.js';

async function until(predicate) {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await delay(5);
  }
  assert.fail('condition did not settle in time');
}

test('new OBS presets and Showcase use neutral Overlay names without OCLR branding', async t => {
  const studio = new Studio();
  studio.useUuids = true;
  studio.kinds.push('color_source_v3', 'wasapi_process_output_capture');
  const store = new SessionStore();
  const obs = new ObsController({ overlayUrl: () => 'http://127.0.0.1:3011/overlay', Socket: studio.Socket, scanMs: 20000 });
  t.after(() => { obs.close(); store.close(); });
  await obs.start(store);
  await obs.command({ action: 'connect', port: 4455, password: 'test-only' });
  await until(() => obs.phase === 'ready');

  await obs.command({ action: 'create' });
  await obs.command({ action: 'create-showcase' });
  await obs.command({ action: 'setup-showcase-transition' });
  await obs.command({ action: 'stream-chat', code: 'TESTONLY000001' });

  for (const name of [presetScenes.regular, presetScenes.ex, showcaseScene]) {
    assert.ok(studio.scenes.has(name), `missing scene ${name}`);
    assert.doesNotMatch(name, /OCLR/i);
  }
  for (const inputName of studio.inputs.keys()) {
    assert.doesNotMatch(inputName, /OCLR/i);
  }
  assert.match(studio.inputs.get('Overlay · 直播间弹幕').inputSettings.css, /@keyframes stream-chat-line-in/);
  assert.doesNotMatch(studio.inputs.get('Overlay · 直播间弹幕').inputSettings.css, /oclr-chat-line-in/);
});

test('legacy saved OCLR OBS match preset remains managed across reconnect, scan, lineup, 4K render, measure and repair', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'overlay-legacy-obs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'obs-settings.json');
  const studio = new Studio();
  studio.useUuids = true;
  studio.kinds.push('color_source_v3', 'wasapi_process_output_capture');

  const legacyBrowser = 'OCLR · 比赛画面';
  const legacyAudio = 'OCLR · osu!tourney 音频';
  const legacyChat = 'OCLR · 直播间弹幕';
  const legacyCapture = slot => `OCLR · 捕获 ${slot}`;
  const overlayUrl = 'http://127.0.0.1:3011/overlay';

  const reg = await studio.request('CreateScene', { sceneName: legacyPresetScenes.regular });
  const ex = await studio.request('CreateScene', { sceneName: legacyPresetScenes.ex });
  const inputIds = {};
  for (const slot of slots) {
    const name = legacyCapture(slot);
    const created = await studio.request('CreateInput', {
      sceneName: legacyPresetScenes.regular,
      inputName: name,
      inputKind: 'game_capture',
      inputSettings: { capture_mode: 'window', window: '', priority: 1, capture_cursor: false, cursor: false, capture_audio: false },
      sceneItemEnabled: true,
    });
    inputIds[name] = created.inputUuid;
    await studio.request('CreateSceneItem', { sceneName: legacyPresetScenes.ex, sourceUuid: created.inputUuid, sceneItemEnabled: exPositions.includes(slot) });
  }
  const browserCreated = await studio.request('CreateInput', {
    sceneName: legacyPresetScenes.regular,
    inputName: legacyBrowser,
    inputKind: 'browser_source',
    inputSettings: { url: overlayUrl, width: 1920, height: 1080, fps_custom: true, fps: 60, shutdown: false, restart_when_active: false },
    sceneItemEnabled: true,
  });
  inputIds[legacyBrowser] = browserCreated.inputUuid;
  await studio.request('CreateSceneItem', { sceneName: legacyPresetScenes.ex, sourceUuid: browserCreated.inputUuid, sceneItemEnabled: true });

  const audioCreated = await studio.request('CreateInput', {
    sceneName: legacyPresetScenes.regular,
    inputName: legacyAudio,
    inputKind: 'wasapi_process_output_capture',
    inputSettings: { window: '', priority: 2 },
    sceneItemEnabled: true,
  });
  await studio.request('CreateSceneItem', { sceneName: legacyPresetScenes.ex, sourceUuid: audioCreated.inputUuid, sceneItemEnabled: true });

  const chatCreated = await studio.request('CreateInput', {
    sceneName: legacyPresetScenes.regular,
    inputName: legacyChat,
    inputKind: 'browser_source',
    inputSettings: { url: 'https://blive.chat/room/TESTONLY000001?roomKeyType=2', width: 398, height: 112, css: '/* custom */' },
    sceneItemEnabled: true,
  });
  const chatEx = await studio.request('CreateSceneItem', { sceneName: legacyPresetScenes.ex, sourceUuid: chatCreated.inputUuid, sceneItemEnabled: true });

  await writeFile(file, JSON.stringify({
    enabled: true,
    port: 4455,
    password: 'test-only',
    profiles: [{
      name: studio.collection,
      regular: legacyPresetScenes.regular,
      ex: legacyPresetScenes.ex,
      sceneIds: { regular: reg.sceneUuid, ex: ex.sceneUuid },
      follow: true,
      streamChat: {
        code: 'TESTONLY000001',
        name: legacyChat,
        uuid: chatCreated.inputUuid,
        pending: false,
        items: { [reg.sceneUuid]: { id: chatCreated.sceneItemId }, [ex.sceneUuid]: { id: chatEx.sceneItemId } },
      },
      preset: {
        ready: true,
        kind: 'game_capture',
        sceneIds: { regular: reg.sceneUuid, ex: ex.sceneUuid },
        inputIds,
        lineup: [...exPositions],
        manualEmpty: [],
        appliedSource: '16x9',
        applicationAudio: { name: legacyAudio, uuid: audioCreated.inputUuid },
      },
    }],
  }));

  const store = new SessionStore();
  const obs = new ObsController({ file, overlayUrl: () => overlayUrl, Socket: studio.Socket, scanMs: 20000 });
  t.after(() => { obs.close(); store.close(); });
  await obs.start(store);
  await until(() => obs.phase === 'ready');
  await obs.tail;

  const snap = obs.snapshot();
  assert.equal(snap.managed, true);
  assert.equal(snap.error, '');
  assert.equal(snap.regular, legacyPresetScenes.regular);
  assert.equal(snap.ex, legacyPresetScenes.ex);
  assert.equal(snap.audio.input, legacyAudio);
  assert.equal(snap.audio.bound, true);
  assert.equal(studio.inputs.get(legacyCapture('A1')).inputSettings.window, clientWindow(0).itemValue);
  assert.equal(studio.inputs.get(legacyChat).inputSettings.css, '/* custom */');
  assert.equal(studio.scenes.has(presetScenes.regular), false);

  // 4K overlay rendering, EX lineup swap, and measurement all work on legacy preset.
  const rendered = await obs.command({ action: 'overlay-rendering', highResolution: true });
  assert.equal(rendered.overlayRendering.applied, true);
  assert.equal(studio.inputs.get(legacyBrowser).inputSettings.width, 3840);

  await obs.command({ action: 'lineup', position: 'A3', slot: 'A4' });
  assert.equal(studio.scenes.get(legacyPresetScenes.ex).find(i => i.sourceName === legacyCapture('A4')).sceneItemEnabled, true);
  assert.equal(studio.scenes.get(legacyPresetScenes.ex).find(i => i.sourceName === legacyCapture('A3')).sceneItemEnabled, false);

  const measured = await obs.command({ action: 'measure' });
  assert.ok(measured.measurements.some(row => row.input === legacyCapture('A1') && row.position === 'A1'));

  // Rebuilding a deleted legacy scene repairs it with its legacy name and shared inputs.
  await studio.removeScene(legacyPresetScenes.ex);
  await obs.command({ action: 'create' });
  assert.ok(studio.scenes.has(legacyPresetScenes.ex));
  assert.equal(studio.scenes.has(presetScenes.ex), false);
  assert.equal(studio.scenes.get(legacyPresetScenes.ex).find(i => i.sourceName === legacyBrowser).sourceUuid, browserCreated.inputUuid);
});

test('legacy saved OCLR Showcase profile remains active with cover/artwork transition and shared chat', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'overlay-legacy-showcase-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'obs-settings.json');
  const studio = new Studio();
  studio.useUuids = true;
  studio.kinds.push('color_source_v3', 'wasapi_process_output_capture');

  const scene = await studio.request('CreateScene', { sceneName: legacyShowcaseScene });
  const browser = await studio.request('CreateInput', {
    sceneName: legacyShowcaseScene,
    inputName: 'OCLR · Showcase 画面',
    inputKind: 'browser_source',
    inputSettings: { url: 'http://127.0.0.1:3011/showcase?clean=1', width: 1920, height: 1080, fps_custom: true, fps: 60 },
    sceneItemEnabled: true,
  });
  const cap = await studio.request('CreateInput', {
    sceneName: legacyShowcaseScene,
    inputName: 'OCLR · Showcase osu! 捕获',
    inputKind: 'game_capture',
    inputSettings: { capture_mode: 'window', window: '', priority: 1, capture_cursor: false, cursor: false, capture_audio: false },
    sceneItemEnabled: true,
  });
  const audio = await studio.request('CreateInput', {
    sceneName: legacyShowcaseScene,
    inputName: 'OCLR · Showcase osu! 音频',
    inputKind: 'wasapi_process_output_capture',
    inputSettings: { window: '', priority: 2 },
    sceneItemEnabled: true,
  });

  await writeFile(file, JSON.stringify({
    enabled: true,
    port: 4455,
    password: 'test-only',
    profiles: [{
      name: studio.collection,
      regular: '',
      ex: '',
      follow: false,
      preset: null,
      showcase: {
        ready: true,
        sceneUuid: scene.sceneUuid,
        inputUuid: browser.inputUuid,
        itemId: browser.sceneItemId,
        pendingPlacement: false,
        capture: { ready: true, itemId: cap.sceneItemId, inputUuid: cap.inputUuid, status: 'missing' },
        audio: { ready: true, itemId: audio.sceneItemId, inputUuid: audio.inputUuid, status: 'missing' },
      },
    }],
  }));

  const store = new SessionStore();
  const obs = new ObsController({ file, overlayUrl: () => 'http://127.0.0.1:3011/overlay', Socket: studio.Socket, scanMs: 20000 });
  t.after(() => { obs.close(); store.close(); });
  await obs.start(store);
  await until(() => obs.phase === 'ready');
  await obs.tail;

  assert.equal(obs.snapshot().showcase, true);
  await obs.command({ action: 'setup-showcase-transition' });
  assert.ok(studio.inputs.has('OCLR · Showcase 过场'));
  assert.ok(studio.inputs.has('OCLR · Showcase 过场美术'));
  assert.equal(studio.scenes.has(showcaseScene), false);

  studio.cut(legacyShowcaseScene);
  await until(() => obs.snapshot().showcaseTransition.active && obs.snapshot().showcaseTransition.covered === true);
  assert.equal(obs.replayLaunchGate(), 'ready');

  await obs.command({ action: 'stream-chat', code: 'TESTONLY000001' });
  assert.equal(obs.snapshot().streamChat, 'configured');
  assert.ok(studio.scenes.get(legacyShowcaseScene).some(i => i.sourceName === 'Overlay · 直播间弹幕'));
});

test('showcase-replay-files falls back to TourneyOverlay/StreamOverlayLauncher/settings.json and neutral temp prefix', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'overlay-replay-fallback-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const stableDir = join(dir, 'osu-stable');
  await mkdir(stableDir, { recursive: true });
  const stableExe = join(stableDir, 'osu!.exe');
  await writeFile(stableExe, 'synthetic osu executable');

  const settingsDir = join(dir, 'TourneyOverlay', 'StreamOverlayLauncher');
  await mkdir(settingsDir, { recursive: true });
  await writeFile(join(settingsDir, 'settings.json'), JSON.stringify({ osuStablePath: stableExe }));

  const previousSettings = process.env.OCLR_LAUNCHER_SETTINGS;
  const previousLocalAppData = process.env.LOCALAPPDATA;
  const previousTemp = process.env.OCLR_REPLAY_TEMP;
  delete process.env.OCLR_LAUNCHER_SETTINGS;
  process.env.LOCALAPPDATA = dir;
  process.env.OCLR_REPLAY_TEMP = join(dir, 'replays');
  t.after(() => {
    if (previousSettings === undefined) delete process.env.OCLR_LAUNCHER_SETTINGS;
    else process.env.OCLR_LAUNCHER_SETTINGS = previousSettings;
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocalAppData;
    if (previousTemp === undefined) delete process.env.OCLR_REPLAY_TEMP;
    else process.env.OCLR_REPLAY_TEMP = previousTemp;
  });

  const resolved = await stableReplayClient();
  assert.equal(basename(resolved).toLowerCase(), 'osu!.exe');
  assert.equal(basename(dirname(resolved)), 'osu-stable');

  const staged = await stageReplayFile(Buffer.from('synthetic replay'));
  t.after(() => staged.dispose());
  assert.match(basename(dirname(staged.path)), /^showcase-replay-/);
});
