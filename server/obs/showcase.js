import { ObsError } from './socket.js';
import { windowOptions } from './presets.js';

export const showcaseScene = 'Overlay · Showcase';
export const showcaseBrowser = 'Overlay · Showcase 画面';

export const showcaseCapture = 'Overlay · Showcase osu! 捕获';
export const showcaseAudio = 'Overlay · Showcase osu! 音频';
export const legacyShowcaseScene = 'OCLR · Showcase';

export function showcaseNames(showcase) {
  const legacy = Boolean(showcase && showcase.naming !== 'overlay');
  const prefix = legacy ? 'OCLR' : 'Overlay';
  return {
    legacy,
    scene: `${prefix} · Showcase`,
    browser: `${prefix} · Showcase 画面`,
    capture: `${prefix} · Showcase osu! 捕获`,
    audio: `${prefix} · Showcase osu! 音频`,
    cover: `${prefix} · Showcase 过场`,
    artwork: `${prefix} · Showcase 过场美术`,
  };
}
const audioKind = 'wasapi_process_output_capture';
// Executable priority with an empty executable prevents matching untitled windows.
const unboundAudio = { window: '', priority: 2 };
const captureKinds = ['game_capture', 'window_capture'];
const captureTransform = { alignment: 5, positionX: 160, positionY: 100, scaleX: 1, scaleY: 1,
  boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: 1600, boundsHeight: 800 };
const captureError = () => new ObsError('Showcase osu! 捕获同名、已改名或已被替换，请在 OBS 核对来源后重试。');
const captureSettings = kind => ({ ...(kind === 'game_capture' ? { capture_mode: 'window' } : {}),
  window: '', priority: 1, capture_cursor: false, cursor: false, capture_audio: false });

async function stableWindow(call, inputName) {
  const { propertyItems } = await call('GetInputPropertiesListPropertyItems', { inputName, propertyName: 'window' });
  const { choices, windows } = windowOptions(propertyItems || []);
  const matches = choices.filter(w => w.label.toLowerCase() === 'osu!');
  const candidate = matches.length === 1 && windows.includes(matches[0]) ? matches[0] : null;
  return { candidate, status: candidate ? 'bound' : matches.length ? 'ambiguous' : 'missing' };
}

async function installShowcaseCapture(call, target, previous, input, kind, browserId, save, captureName = showcaseCapture) {
  if (!kind && !input) {
    if (previous?.status !== 'unsupported') await save({ status: 'unsupported' });
    return;
  }
  let state = previous || {};
  const checkpoint = async change => {
    state = { ...state, ...change };
    await save(state);
  };
  let { sceneItems } = await call('GetSceneItemList', target);
  const captureItems = sceneItems.filter(item => item.sourceName === captureName);
  if (captureItems.length > 1) throw captureError();
  let itemId = captureItems[0]?.sceneItemId;
  if (!itemId) {
    await checkpoint({ ready: false, itemId: null, inputUuid: input?.inputUuid || null });
    const added = input
      ? await call('CreateSceneItem', { ...target, ...(input.inputUuid ? { sourceUuid: input.inputUuid } : { sourceName: captureName }), sceneItemEnabled: false })
      : await call('CreateInput', { ...target, inputName: captureName, inputKind: kind, inputSettings: captureSettings(kind), sceneItemEnabled: false });
    itemId = added.sceneItemId;
    await checkpoint({ inputUuid: input?.inputUuid || added.inputUuid || null });
  }
  const item = { ...target, sceneItemId: itemId };
  if (!state.ready || state.itemId !== itemId) {
    await call('SetSceneItemTransform', { ...item, sceneItemTransform: captureTransform });
    ({ sceneItems } = await call('GetSceneItemList', target));
    const otherItems = sceneItems.filter(i => i.sceneItemId !== itemId);
    const browserIndex = otherItems.findIndex(i => i.sceneItemId === browserId);
    if (browserIndex < 0) throw captureError();
    await call('SetSceneItemIndex', { ...item, sceneItemIndex: browserIndex + 1 });
  }
  if (!captureItems[0]?.sceneItemLocked) await call('SetSceneItemLocked', { ...item, sceneItemLocked: true });
  if (!captureItems[0]?.sceneItemEnabled) await call('SetSceneItemEnabled', { ...item, sceneItemEnabled: true });
  if (!state.ready || state.itemId !== itemId) {
    await checkpoint({ ready: true, itemId, inputUuid: state.inputUuid || input?.inputUuid || captureItems[0]?.sourceUuid || null });
  }
  const { inputSettings } = await call('GetInputSettings', { inputName: captureName });
  const { candidate, status: detected } = await stableWindow(call, captureName);
  let status = detected === 'bound' ? 'missing' : detected;
  if (!inputSettings.window && candidate) {
    await call('SetInputSettings', { inputName: captureName, inputSettings: { window: candidate.value, priority: 1 }, overlay: true });
    status = 'bound';
  } else if (inputSettings.window) {
    if (inputSettings.window === candidate?.value && inputSettings.priority === 1) status = 'bound';
    else if (!inputSettings.window.toLowerCase().startsWith('osu!:') || inputSettings.priority !== 1) status = 'manual';
  }
  if (status !== state.status) await checkpoint({ status });
}

const audioCollision = () => new ObsError('Showcase osu! 音频同名、已改名或已被替换，请在 OBS 核对来源后重试。');

async function installShowcaseAudio(call, target, previous, input, supported, save, audioName = showcaseAudio) {
  if (!supported && !input) {
    if (previous?.status !== 'unsupported') await save({ status: 'unsupported' });
    return;
  }
  let state = previous || {};
  const checkpoint = async change => {
    state = { ...state, ...change };
    await save(state);
  };
  const { sceneItems } = await call('GetSceneItemList', target);
  const matches = sceneItems.filter(item => item.sourceName === audioName);
  const existing = matches[0];
  if (matches.length > 1 || (existing && input?.inputUuid && existing.sourceUuid !== input.inputUuid)) throw audioCollision();
  let itemId = existing?.sceneItemId;
  if (!existing) {
    await checkpoint({ ready: false, itemId: null, inputUuid: input?.inputUuid || null });
    const added = input
      ? await call('CreateSceneItem', { ...target, ...(input.inputUuid ? { sourceUuid: input.inputUuid } : { sourceName: audioName }), sceneItemEnabled: false })
      : await call('CreateInput', { ...target, inputName: audioName, inputKind: audioKind, inputSettings: unboundAudio, sceneItemEnabled: false });
    itemId = added.sceneItemId;
    await checkpoint({ inputUuid: input?.inputUuid || added.inputUuid || null });
  }
  const item = { ...target, sceneItemId: itemId };
  if (!state.ready || state.itemId !== itemId) await call('SetSceneItemIndex', { ...item, sceneItemIndex: 0 });
  if (!existing?.sceneItemLocked) await call('SetSceneItemLocked', { ...item, sceneItemLocked: true });

  const { candidate, status } = await stableWindow(call, audioName);
  const settings = candidate ? { window: candidate.value, priority: 1 } : unboundAudio;
  const { inputSettings } = await call('GetInputSettings', { inputName: audioName });
  if (inputSettings.window !== settings.window || inputSettings.priority !== settings.priority) {
    await call('SetInputSettings', { inputName: audioName, inputSettings: settings, overlay: true });
  }
  if (!existing?.sceneItemEnabled) await call('SetSceneItemEnabled', { ...item, sceneItemEnabled: true });
  if (!state.ready || state.itemId !== itemId || state.status !== status) {
    await checkpoint({ ready: true, itemId, inputUuid: state.inputUuid || input?.inputUuid || existing?.sourceUuid || null, status });
  }
}

// Browser and game stay below the transition layers. Updating an existing
// scene restores the managed items' enable/lock defaults without repositioning them.
export async function buildShowcase(call, previous, url, save) {
  const { baseWidth, baseHeight } = await call('GetVideoSettings');
  if (baseWidth !== 1920 || baseHeight !== 1080) throw new ObsError('请先将 OBS 基础画布设为 1920×1080，再创建 Showcase 场景。');
  const { inputKinds } = await call('GetInputKindList');
  if (!inputKinds.includes('browser_source')) throw new ObsError('OBS 缺少浏览器源，请核对 OBS 安装。');
  const { scenes } = await call('GetSceneList');
  const { inputs } = await call('GetInputList');
  const { groups } = await call('GetGroupList');
  let state = previous ? { ...previous } : { naming: 'overlay' };
  const names = showcaseNames(state);
  let scene = scenes.find(s => s.sceneName === names.scene);
  const input = inputs.find(i => i.inputName === names.browser);
  const capture = inputs.find(i => i.inputName === names.capture);
  const previousCapture = state.capture;
  const audio = inputs.find(i => i.inputName === names.audio);
  const previousAudio = state.audio;
  if (groups.includes(names.audio) || scenes.some(s => s.sceneName === names.audio) ||
      (audio && (!previousAudio || previousAudio.status === 'unsupported' || audio.inputKind !== audioKind ||
        (previousAudio.inputUuid && previousAudio.inputUuid !== audio.inputUuid))) ||
      (!audio && previousAudio?.inputUuid && inputs.some(i => i.inputUuid === previousAudio.inputUuid))) throw audioCollision();
  if (audio && !previousAudio.inputUuid && !previousAudio.ready) {
    const { inputSettings } = await call('GetInputSettings', { inputName: names.audio });
    if (!Object.entries(unboundAudio).every(([key, value]) => inputSettings[key] === value)) throw audioCollision();
  }
  const kind = captureKinds.find(name => inputKinds.includes(name));
  if (groups.includes(names.capture) || scenes.some(s => s.sceneName === names.capture) ||
      (capture && (!previousCapture || previousCapture.status === 'unsupported' || !captureKinds.includes(capture.inputKind) ||
        (previousCapture.inputUuid && previousCapture.inputUuid !== capture.inputUuid))) ||
      (!capture && previousCapture?.inputUuid && inputs.some(i => i.inputUuid === previousCapture.inputUuid))) throw captureError();
  if (capture && !previousCapture.inputUuid && !previousCapture.ready) {
    const { inputSettings } = await call('GetInputSettings', { inputName: names.capture });
    if (!Object.entries(captureSettings(capture.inputKind)).every(([key, value]) => inputSettings[key] === value)) throw captureError();
  }
  if ((scene && (!previous || (state.sceneUuid && state.sceneUuid !== scene.sceneUuid))) ||
      (!scene && state.sceneUuid && scenes.some(s => s.sceneUuid === state.sceneUuid))) {
    throw new ObsError('Showcase 场景同名或已改名，请在 OBS 核对场景后重试。');
  }
  if (groups.includes(names.scene) || groups.includes(names.browser) || inputs.some(i => i.inputName === names.scene) || scenes.some(s => s.sceneName === names.browser)) {
    throw new ObsError('Showcase 名称已被占用，请在 OBS 给同名项目改名后重试。');
  }
  if (!input && state.inputUuid && inputs.some(i => i.inputUuid === state.inputUuid)) throw new ObsError('Showcase 浏览器源已改名，请在 OBS 恢复原名后重试。');
  if (input) {
    if (!previous || input.inputKind !== 'browser_source' || (state.inputUuid && input.inputUuid !== state.inputUuid)) throw new ObsError('Showcase 浏览器源同名或已被替换，请在 OBS 核对来源后重试。');
    if (!state.inputUuid) {
      const { inputSettings } = await call('GetInputSettings', { inputName: names.browser });
      if (inputSettings.url !== url || inputSettings.width !== 1920 || inputSettings.height !== 1080) throw new ObsError('Showcase 浏览器源与原设置不符，请在 OBS 核对后重试。');
    }
  }
  const checkpoint = async change => { state = { ...state, ...change }; await save(state); };
  if (scene?.sceneUuid && !state.sceneUuid) await checkpoint({ sceneUuid: scene.sceneUuid });
  if (input?.inputUuid && !state.inputUuid) await checkpoint({ inputUuid: input.inputUuid });
  if (!previous) await checkpoint({ ready: false });
  if (!scene) {
    await checkpoint({ ready: false, itemId: null, pendingPlacement: true });
    scene = await call('CreateScene', { sceneName: names.scene });
    await checkpoint({ sceneUuid: scene.sceneUuid || null });
  }
  const target = state.sceneUuid ? { sceneUuid: state.sceneUuid } : { sceneName: names.scene };
  const { sceneItems } = await call('GetSceneItemList', target);
  const items = sceneItems.filter(item => item.sourceName === names.browser);
  if (items.length > 1) throw new ObsError('Showcase 场景里有多个浏览器源场景项，请在 OBS 保留一项后重试。');
  let itemId = items[0]?.sceneItemId;
  if (!input || !items.length) {
    await checkpoint({ ready: false, pendingPlacement: true });
    const added = input
      ? await call('CreateSceneItem', { ...target, ...(input.inputUuid ? { sourceUuid: input.inputUuid } : { sourceName: names.browser }), sceneItemEnabled: false })
      : await call('CreateInput', { ...target, inputName: names.browser, inputKind: 'browser_source',
        inputSettings: { url, width: 1920, height: 1080, fps_custom: true, fps: 60, shutdown: false, restart_when_active: false }, sceneItemEnabled: false });
    itemId = added.sceneItemId;
    await checkpoint({ inputUuid: input?.inputUuid || added.inputUuid || null });
  }
  if (state.pendingPlacement || !state.ready || state.itemId !== itemId) {
    const item = { ...target, sceneItemId: itemId };
    await call('SetSceneItemTransform', { ...item, sceneItemTransform: { alignment: 5, positionX: 0, positionY: 0, scaleX: 1, scaleY: 1, boundsType: 'OBS_BOUNDS_NONE' } });
    await call('SetSceneItemIndex', { ...item, sceneItemIndex: 0 });
    await call('SetSceneItemLocked', { ...item, sceneItemLocked: true });
    await call('SetSceneItemEnabled', { ...item, sceneItemEnabled: true });
    await checkpoint({ ready: true, itemId, pendingPlacement: false });
  }
  await installShowcaseCapture(call, target, state.capture, capture, kind, itemId, value => checkpoint({ capture: value }), names.capture);
  await installShowcaseAudio(call, target, state.audio, audio, inputKinds.includes(audioKind), value => checkpoint({ audio: value }), names.audio);
  return state;
}

export const showcaseCover = 'Overlay · Showcase 过场';
export const showcaseArtwork = 'Overlay · Showcase 过场美术';
const artworkTransform = { alignment: 5, positionX: 0, positionY: 0, scaleX: 1, scaleY: 1,
  rotation: 0, boundsType: 'OBS_BOUNDS_NONE', cropTop: 0, cropRight: 0, cropBottom: 0, cropLeft: 0 };
const coverKinds = ['color_source_v3', 'color_source_v2', 'color_source'];
const coverSettings = { width: 1600, height: 800, color: 0xffc6d7e1 };
const legacyCoverColors = new Set([0xff281633, 0xffecf1f3]);
const matchesCoverSettings = (settings, { allowLegacy = false } = {}) =>
  settings?.width === coverSettings.width &&
  settings?.height === coverSettings.height &&
  (settings?.color === coverSettings.color || (allowLegacy && legacyCoverColors.has(settings?.color)));
const coverTransform = { alignment: 5, positionX: 160, positionY: 100, scaleX: 1, scaleY: 1,
  rotation: 0, boundsType: 'OBS_BOUNDS_NONE', cropTop: 0, cropRight: 0, cropBottom: 0, cropLeft: 0 };
const coverError = () => new ObsError('Showcase 遮挡未确认，请在 OBS 核对过场来源与层级，或重新设置。');
const sceneTarget = showcase => showcase.sceneUuid ? { sceneUuid: showcase.sceneUuid } : { sceneName: showcaseNames(showcase).scene };
const topItem = items => items.every(i => Number.isInteger(i.sceneItemIndex))
  ? items.find(i => i.sceneItemIndex === items.length - 1) : items.at(-1);

function findCover(items, layer, coverName = showcaseCover) {
  const matches = items.filter(item => item.sourceName === coverName);
  if (matches.length !== 1 || (layer.inputUuid && matches[0].sourceUuid !== layer.inputUuid) ||
      (layer.ready && matches[0].sceneItemId !== layer.itemId)) throw coverError();
  return matches[0];
}

export async function installShowcaseCover(call, showcase, save) {
  const { baseWidth, baseHeight } = await call('GetVideoSettings');
  if (baseWidth !== 1920 || baseHeight !== 1080) throw new ObsError('请先将 OBS 基础画布设为 1920×1080。');
  const names = showcaseNames(showcase);
  const target = sceneTarget(showcase);
  const { inputs } = await call('GetInputList');
  const { groups } = await call('GetGroupList');
  const { scenes } = await call('GetSceneList');
  if (groups.includes(names.cover) || scenes.some(s => s.sceneName === names.cover)) throw coverError();
  const input = inputs.find(value => value.inputName === names.cover);
  const previous = showcase.transition;
  if (input && (!previous || !coverKinds.includes(input.inputKind) ||
      (previous.inputUuid && previous.inputUuid !== input.inputUuid))) throw coverError();
  if (!input && previous?.inputUuid && inputs.some(i => i.inputUuid === previous.inputUuid)) throw coverError();
  if (input && !previous.inputUuid) {
    const { inputSettings } = await call('GetInputSettings', { inputName: names.cover });
    if (!matchesCoverSettings(inputSettings, { allowLegacy: true })) throw coverError();
  }
  const { inputKinds } = await call('GetInputKindList');
  const kind = coverKinds.find(value => inputKinds.includes(value));
  if (!input && !kind) throw new ObsError('OBS 缺少色彩来源，无法建立 Showcase 过场。');
  await save({ ...previous, ready: false, inputUuid: input?.inputUuid ?? null });
  let { sceneItems } = await call('GetSceneItemList', target);
  if (sceneItems.filter(item => item.sourceName === names.cover).length > 1) throw coverError();
  if (!sceneItems.some(item => item.sourceName === names.cover)) {
    const result = input
      ? await call('CreateSceneItem', { ...target, sourceName: names.cover, sceneItemEnabled: false })
      : await call('CreateInput', { ...target, inputName: names.cover, inputKind: kind, inputSettings: coverSettings, sceneItemEnabled: false });
    await save({ ready: false, inputUuid: input?.inputUuid ?? result.inputUuid ?? null });
    ({ sceneItems } = await call('GetSceneItemList', target));
  }
  const layer = { ready: false, inputUuid: input?.inputUuid ?? null };
  const existing = findCover(sceneItems, layer, names.cover);
  const item = { ...target, sceneItemId: existing.sceneItemId };
  await call('SetInputSettings', { inputName: names.cover, inputSettings: coverSettings, overlay: true });
  await call('SetSceneItemTransform', { ...item, sceneItemTransform: coverTransform });
  await call('SetSceneItemLocked', { ...item, sceneItemLocked: true });
  const complete = { ready: true, itemId: existing.sceneItemId, inputUuid: existing.sourceUuid ?? null, ...(previous?.artwork ? { artwork: previous.artwork } : {}) };
  await setShowcaseCover(call, { ...showcase, transition: { ...complete, artwork: undefined } }, true, () => true);
  await save(complete);
}

// A persistent transparent browser animates above every source, including chat.
// Keep the existing opaque replay mask underneath as a fallback while it loads.
export async function installShowcaseArtwork(call, showcase, url, save) {
  const names = showcaseNames(showcase);
  const target = sceneTarget(showcase);
  const previous = showcase.transition.artwork;
  const { inputs } = await call('GetInputList');
  const { groups } = await call('GetGroupList');
  const { scenes } = await call('GetSceneList');
  const input = inputs.find(value => value.inputName === names.artwork);
  if (groups.includes(names.artwork) || scenes.some(s => s.sceneName === names.artwork) ||
      (input && (!previous || input.inputKind !== 'browser_source' || (previous.inputUuid && input.inputUuid !== previous.inputUuid))) ||
      (!input && previous?.inputUuid && inputs.some(value => value.inputUuid === previous.inputUuid))) throw coverError();
  const inputSettings = { url, width: 1920, height: 1080, fps_custom: true, fps: 60, shutdown: false, restart_when_active: false };
  if (input && !previous.inputUuid) {
    const { inputSettings: saved } = await call('GetInputSettings', { inputName: names.artwork });
    if (saved.url !== previous.url || saved.width !== 1920 || saved.height !== 1080) throw coverError();
  }
  let { sceneItems } = await call('GetSceneItemList', target);
  let matches = sceneItems.filter(item => item.sourceName === names.artwork);
  if (matches.length > 1) throw coverError();
  await save({ ...previous, ready: false, inputUuid: input?.inputUuid ?? null, url });
  if (!matches.length) {
    const added = input
      ? await call('CreateSceneItem', { ...target, sourceName: names.artwork, sceneItemEnabled: false })
      : await call('CreateInput', { ...target, inputName: names.artwork, inputKind: 'browser_source', inputSettings, sceneItemEnabled: false });
    await save({ ready: false, inputUuid: input?.inputUuid ?? added.inputUuid ?? null, url });
    ({ sceneItems } = await call('GetSceneItemList', target));
    matches = sceneItems.filter(item => item.sourceName === names.artwork);
  }
  const artwork = matches[0];
  if (!artwork || (input?.inputUuid && artwork.sourceUuid !== input.inputUuid)) throw coverError();
  const item = { ...target, sceneItemId: artwork.sceneItemId };
  await call('SetInputSettings', { inputName: names.artwork, inputSettings, overlay: true });
  await call('SetSceneItemTransform', { ...item, sceneItemTransform: artworkTransform });
  await call('SetSceneItemIndex', { ...item, sceneItemIndex: sceneItems.length - 1 });
  await call('SetSceneItemLocked', { ...item, sceneItemLocked: true });
  await call('SetSceneItemEnabled', { ...item, sceneItemEnabled: true });
  await save({ ready: true, inputUuid: artwork.sourceUuid ?? null, itemId: artwork.sceneItemId, url });
}

// Confirm the actual OBS item, not just our requested state. OBS lists back to
// front. Recheck the index to account for captures added after configuration.
export async function setShowcaseCover(call, showcase, enabled, current) {
  const names = showcaseNames(showcase);
  const target = sceneTarget(showcase);
  const { sceneItems } = await call('GetSceneItemList', target);
  const cover = findCover(sceneItems, showcase.transition, names.cover);
  const item = { ...target, sceneItemId: cover.sceneItemId };
  if (!current()) return null;
  if (enabled) {
    const [{ inputSettings }, { sceneItemTransform }] = await Promise.all([
      call('GetInputSettings', { inputName: names.cover }),
      call('GetSceneItemTransform', item),
    ]);
    if (!matchesCoverSettings(inputSettings, { allowLegacy: true }) ||
        !Object.entries(coverTransform).every(([key, value]) => sceneItemTransform[key] === value)) throw coverError();
    if (inputSettings.color !== coverSettings.color) {
      await call('SetInputSettings', { inputName: names.cover, inputSettings: { color: coverSettings.color }, overlay: true });
    }
  }
  if (!current()) return null;
  const art = showcase.transition.artwork;
  const coverIndex = sceneItems.length - (art?.ready ? 2 : 1);
  const atIndex = sceneItems.every(i => Number.isInteger(i.sceneItemIndex))
    ? sceneItems.find(i => i.sceneItemIndex === coverIndex) : sceneItems[coverIndex];
  const movedCover = enabled && (atIndex?.sceneItemId !== cover.sceneItemId || (art?.ready && topItem(sceneItems)?.sceneItemId !== art.itemId));
  if (movedCover) {
    await call('SetSceneItemIndex', { ...item, sceneItemIndex: sceneItems.length - 1 });
  }
  if (!current()) return null;
  if (enabled && !cover.sceneItemEnabled) await call('SetSceneItemEnabled', { ...item, sceneItemEnabled: true });
  if (art?.ready) {
    const matches = sceneItems.filter(item => item.sourceName === names.artwork);
    const layer = matches[0];
    if (matches.length !== 1 || layer.sceneItemId !== art.itemId || (art.inputUuid && layer.sourceUuid !== art.inputUuid)) throw coverError();
    const artItem = { ...target, sceneItemId: layer.sceneItemId };
    const [{ inputSettings }, { sceneItemTransform }] = await Promise.all([
      call('GetInputSettings', { inputName: names.artwork }), call('GetSceneItemTransform', artItem),
    ]);
    if (inputSettings.url !== art.url || inputSettings.width !== 1920 || inputSettings.height !== 1080 ||
        !Object.entries(artworkTransform).every(([key, value]) => sceneItemTransform[key] === value)) throw coverError();
    if (!current()) return null;
    if (movedCover || topItem(sceneItems)?.sceneItemId !== layer.sceneItemId) await call('SetSceneItemIndex', { ...artItem, sceneItemIndex: sceneItems.length - 1 });
    if (!layer.sceneItemEnabled) await call('SetSceneItemEnabled', { ...artItem, sceneItemEnabled: true });
  }
  if (!current()) return null;
  if (!enabled && cover.sceneItemEnabled) await call('SetSceneItemEnabled', { ...item, sceneItemEnabled: false });
  const { sceneItems: latest } = await call('GetSceneItemList', target);
  const confirmed = findCover(latest, showcase.transition, names.cover);
  if (confirmed.sceneItemEnabled !== enabled || (enabled && !art?.ready && topItem(latest)?.sceneItemId !== cover.sceneItemId) ||
      (art?.ready && topItem(latest)?.sceneItemId !== art.itemId)) throw coverError();
  if (enabled && art?.ready) {
    const ordered = latest.every(i => Number.isInteger(i.sceneItemIndex)) ? [...latest].sort((a, b) => a.sceneItemIndex - b.sceneItemIndex) : latest;
    if (ordered.at(-2)?.sceneItemId !== cover.sceneItemId) throw coverError();
  }
  return enabled;
}
