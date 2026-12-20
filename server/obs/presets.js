import { ObsError } from './socket.js';

export const CAPTURE_LAYOUT_VERSION = 2;
export const presetScenes = { regular: 'Overlay · 常规', ex: 'Overlay · EX 3v3' };
export const legacyPresetScenes = { regular: 'OCLR · 常规 4v4', ex: 'OCLR · EX 3v3' };
export const slots = ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4'];
export const exPositions = slots.filter(slot => !slot.endsWith('4'));
const desktopKind = 'wasapi_output_capture';
export const capture = slot => `Overlay · 捕获 ${slot}`;
const captureFor = (prefix, slot) => `${prefix} · 捕获 ${slot}`;
const layouts = Object.keys(presetScenes);

function isLegacyPreset(preset, profile = null) {
  if (preset?.naming === 'overlay') return false;
  if (preset?.naming === 'oclr') return true;
  if (profile && (profile.regular === legacyPresetScenes.regular || profile.ex === legacyPresetScenes.ex)) return true;
  if (preset?.inputIds && Object.keys(preset.inputIds).some(name => name.startsWith('OCLR · '))) return true;
  if (preset?.pendingLocks && Object.values(preset.pendingLocks).some(list => Array.isArray(list) && list.some(name => name.startsWith('OCLR · ')))) return true;
  return Boolean(preset && preset.naming === undefined);
}

export function presetNames(preset, profile = null) {
  const legacy = isLegacyPreset(preset, profile);
  const prefix = legacy ? 'OCLR' : 'Overlay';
  const scenes = legacy ? legacyPresetScenes : presetScenes;
  const browser = `${prefix} · 比赛画面`;
  const captureOf = slot => captureFor(prefix, slot);
  return {
    legacy,
    scenes,
    browser,
    desktopName: `${prefix} · 桌面音频`,
    capture: captureOf,
    sources: [...slots.map(captureOf), browser],
  };
}
const overlayFit = {
  alignment: 5, positionX: 0, positionY: 0, scaleX: 1, scaleY: 1, rotation: 0,
  boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: 1920, boundsHeight: 1080,
  cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0,
};
const overlayFps = { fps_custom: true, fps: 60 };

export function modeSlots(count = 4) {
  const n = Math.max(1, Math.min(4, Number.isSafeInteger(count) ? count : Number.parseInt(String(count), 10) || 4));
  return [
    ...Array.from({ length: n }, (_, index) => `A${index + 1}`),
    ...Array.from({ length: n }, (_, index) => `B${index + 1}`),
  ];
}

export function captureTransform(position, source, countOrEx = 4) {
  const count = typeof countOrEx === 'number'
    ? Math.max(1, Math.min(4, countOrEx))
    : (countOrEx ? 3 : 4);
  const isB = position[0] === 'B';
  const n = Number(position[1]) - 1;
  const is16 = source === '16x9';
  let positionX;
  let positionY;
  let boundsWidth;
  let boundsHeight;

  if (count === 1) {
    boundsWidth = 960;
    boundsHeight = is16 ? 540 : 720;
    positionX = isB ? 960 : 0;
    positionY = is16 ? 176 : 86;
  } else if (count === 2) {
    if (is16) {
      boundsWidth = 608;
      boundsHeight = 342;
      positionX = isB ? 980 : 332;
      positionY = n === 0 ? 98 : 452;
    } else {
      boundsWidth = 480;
      boundsHeight = 360;
      positionX = (isB ? 960 : 0) + (n % 2) * 480;
      positionY = 266;
    }
  } else if (count === 3) {
    // Upright triangle (正三角): top 1 centered + bottom 2, zero shrink (480×360 in 4:3)
    boundsWidth = 480;
    boundsHeight = is16 ? 270 : 360;
    if (n === 0) {
      positionX = isB ? 1200 : 240;
      positionY = is16 ? 140 : 84;
    } else {
      positionX = (isB ? 960 : 0) + (n === 2 ? 480 : 0);
      positionY = is16 ? 482 : 448;
    }
  } else {
    boundsWidth = 480;
    boundsHeight = is16 ? 270 : 360;
    positionX = (isB ? 960 : 0) + (n % 2) * 480;
    positionY = n < 2 ? (is16 ? 140 : 84) : (is16 ? 482 : 448);
  }

  return {
    alignment: 5,
    positionX,
    positionY,
    boundsType: 'OBS_BOUNDS_SCALE_INNER',
    boundsAlignment: 0,
    boundsWidth,
    boundsHeight,
  };
}

export async function newPreset(call) {
  const { baseWidth, baseHeight } = await call('GetVideoSettings');
  if (baseWidth !== 1920 || baseHeight !== 1080) throw new ObsError('请在 OBS 的视频设置中将基础画布设为 1920×1080，再创建场景。');
  const { inputKinds } = await call('GetInputKindList');
  const kind = ['game_capture', 'window_capture'].find(name => inputKinds.includes(name));
  if (!kind || !inputKinds.includes('browser_source')) throw new ObsError('创建预设需要 Windows OBS 的游戏捕获或窗口捕获，以及浏览器源。也可以绑定已有场景。');
  const { scenes } = await call('GetSceneList');
  const { inputs } = await call('GetInputList');
  const { groups } = await call('GetGroupList');
  const occupied = new Set([...scenes.map(s => s.sceneName), ...inputs.map(i => i.inputName), ...groups]);
  const names = presetNames({ naming: 'overlay' });
  const collision = [...Object.values(names.scenes), ...names.sources].find(name => occupied.has(name));
  if (collision) throw new ObsError(`「${collision}」已存在。请选择已有场景，或在 OBS 中改名后再创建。`);
  return { naming: 'overlay', ready: false, kind, sceneIds: {}, lineup: [...exPositions], manualEmpty: [], appliedSource: null };
}

function itemId(items, name) {
  const matches = items.filter(item => item.sourceName === name);
  if (matches.length !== 1) throw new ObsError(`请在 OBS 中核对「${name}」，每个比赛场景应有一项此来源。`);
  return matches[0].sceneItemId;
}

function layoutsToBuild(preset, scenes) {
  const { scenes: targetScenes } = presetNames(preset);
  const pending = new Set(preset.pendingLayouts ?? (preset.ready ? [] : layouts));
  for (const [layout, sceneName] of Object.entries(targetScenes)) {
    const existing = scenes.find(scene => scene.sceneName === sceneName);
    const uuid = preset.sceneIds[layout];
    if (!existing) {
      const renamed = uuid && scenes.find(scene => scene.sceneUuid === uuid);
      if (renamed) throw new ObsError(`「${sceneName}」已改名为「${renamed.sceneName}」，请在控制台重新绑定，或在 OBS 恢复原名。`);
      pending.add(layout);
    } else if (!Object.hasOwn(preset.sceneIds, layout) || (uuid && uuid !== existing.sceneUuid)) {
      throw new ObsError(`「${sceneName}」已被其他场景占用，请直接绑定或在 OBS 中改名。`);
    }
  }
  return layouts.filter(layout => pending.has(layout));
}

function sceneTarget(layout, ids, targetScenes = presetScenes) {
  return ids[layout] ? { sceneUuid: ids[layout] } : { sceneName: targetScenes[layout] };
}

export async function applyOverlayRendering(call, preset, highResolution) {
  const video = await call('GetVideoSettings');
  if (video.baseWidth !== 1920 || video.baseHeight !== 1080) throw new ObsError('请使用 1920×1080 OBS 基础画布后重试。');
  const { browser, scenes: targetScenes } = presetNames(preset);
  const knownId = preset.inputIds?.[browser];
  const items = await Promise.all(layouts.map(async layout => {
    const scene = sceneTarget(layout, preset.sceneIds, targetScenes);
    const { sceneItems } = await call('GetSceneItemList', scene);
    const sceneItemId = itemId(sceneItems, browser);
    const { sourceUuid, inputKind } = sceneItems.find(item => item.sceneItemId === sceneItemId);
    if (inputKind !== 'browser_source' || (knownId && sourceUuid !== knownId)) throw new ObsError('请核对比赛场景中的比赛浏览器源。');
    return { sourceUuid, target: { ...scene, sceneItemId } };
  }));
  const inputId = items[0].sourceUuid;
  if (items.some(item => item.sourceUuid !== inputId)) throw new ObsError('常规和 EX 场景需共用同一个比赛浏览器源。');
  const input = inputId ? { inputUuid: inputId } : { inputName: browser };
  const { inputSettings } = await call('GetInputSettings', input);
  const size = highResolution ? { width: 3840, height: 2160 } : { width: 1920, height: 1080 };
  // Install fixed bounds first so either viewport size fits throughout a resize.
  for (const { target } of items) {
    const { sceneItemTransform } = await call('GetSceneItemTransform', target);
    if (Object.entries(overlayFit).some(([key, value]) => sceneItemTransform[key] !== value)) {
      await call('SetSceneItemTransform', { ...target, sceneItemTransform: overlayFit });
    }
  }
  if (inputSettings.width !== size.width || inputSettings.height !== size.height ||
      inputSettings.fps_custom !== overlayFps.fps_custom || inputSettings.fps !== overlayFps.fps) {
    await call('SetInputSettings', { ...input, inputSettings: { ...size, ...overlayFps }, overlay: true });
  }
}

// The previous portable package recorded scene IDs only. If both scenes were
// deleted, an input may still be in use elsewhere; verify its preset settings before reusing it.
async function matchesLegacyInput(call, input, overlayUrl, browser) {
  const { inputSettings } = await call('GetInputSettings', { inputName: input.inputName });
  if (input.inputName === browser) return inputSettings.url === overlayUrl &&
    ((inputSettings.width === 1920 && inputSettings.height === 1080) || (inputSettings.width === 3840 && inputSettings.height === 2160));
  return inputSettings.priority === 1 && inputSettings.capture_cursor === false && inputSettings.cursor === false &&
    (input.inputKind !== 'game_capture' || inputSettings.capture_mode === 'window');
}

export async function buildPreset(call, preset, overlayUrl, source, checkpoint, mode = '4v4') {
  const { scenes } = await call('GetSceneList');
  const names = presetNames(preset);
  const pending = layoutsToBuild(preset, scenes);
  if (!pending.length) return preset;

  const { inputs } = await call('GetInputList');
  const { groups } = await call('GetGroupList');
  const byName = new Map(inputs.map(input => [input.inputName, input]));
  const sceneIds = { ...preset.sceneIds };
  const inputIds = { ...preset.inputIds };
  const itemsByLayout = new Map();
  const linked = new Set();
  for (const layout of layouts) {
    const scene = scenes.find(s => s.sceneName === names.scenes[layout]);
    if (!scene) continue;
    sceneIds[layout] = scene.sceneUuid || null;
    const { sceneItems } = await call('GetSceneItemList', sceneTarget(layout, sceneIds, names.scenes));
    itemsByLayout.set(layout, sceneItems);
    for (const item of sceneItems) linked.add(item.sourceName);
  }
  // Older profiles identify shared inputs through the surviving preset scene.
  // Check both layouts and their names before writing anything to OBS.
  const occupied = new Set([...scenes.map(s => s.sceneName), ...groups]);
  const collision = names.sources.find(name => occupied.has(name)) ??
    pending.map(layout => names.scenes[layout]).find(name => groups.includes(name) || byName.has(name));
  if (collision) throw new ObsError(`「${collision}」的名称已被占用，请在 OBS 中改名后再点「创建比赛场景」。`);
  for (const name of names.sources) {
    const input = byName.get(name);
    if (!input) {
      const renamed = inputIds[name] && inputs.find(other => other.inputUuid === inputIds[name]);
      if (renamed) throw new ObsError(`「${name}」已改名为「${renamed.inputName}」，请在 OBS 恢复原名后再点「创建比赛场景」。`);
      delete inputIds[name]; // A retry can recognize its replacement through the scene we create below.
      continue;
    }
    const expectedKind = name === names.browser ? 'browser_source' : preset.kind;
    const savedId = inputIds[name];
    let owned = savedId ? savedId === input.inputUuid : linked.has(name);
    if (!owned && !savedId && (preset.ready || Object.hasOwn(inputIds, name)) && input.inputKind === expectedKind) {
      owned = await matchesLegacyInput(call, input, overlayUrl, names.browser);
    }
    if (!owned || input.inputKind !== expectedKind) {
      throw new ObsError(`「${name}」与原预设来源不符，请在 OBS 中给该来源改名后再点「创建比赛场景」。`);
    }
    inputIds[name] = input.inputUuid || null;
  }

  const remaining = new Set(pending);
  const pendingLocks = { ...preset.pendingLocks };
  const appliedSource = pending.length === layouts.length ? source : preset.appliedSource;
  const appliedMode = pending.length === layouts.length ? mode : preset.appliedMode;
  const appliedLayoutVersion = pending.length === layouts.length ? CAPTURE_LAYOUT_VERSION : preset.appliedLayoutVersion;
  const saveProgress = () => checkpoint({
    ...preset, ready: false, pendingLayouts: [...remaining], pendingLocks: { ...pendingLocks },
    appliedSource, appliedMode, appliedLayoutVersion, sceneIds: { ...sceneIds }, inputIds: { ...inputIds },
  });
  await saveProgress();
  for (const layout of pending) {
    let sceneItems = itemsByLayout.get(layout);
    if (!sceneItems) {
      const result = await call('CreateScene', { sceneName: names.scenes[layout] });
      sceneIds[layout] = result.sceneUuid || null;
      await saveProgress();
      sceneItems = [];
    }
    const target = sceneTarget(layout, sceneIds, names.scenes);
    const missing = names.sources.filter(name => !sceneItems.some(item => item.sourceName === name));
    pendingLocks[layout] = [...new Set([...(pendingLocks[layout] ?? []), ...missing])];
    await saveProgress();
    for (const name of missing) {
      const overlay = name === names.browser;
      if (byName.has(name)) {
        const input = inputIds[name] ? { sourceUuid: inputIds[name] } : { sourceName: name };
        await call('CreateSceneItem', { ...target, ...input, sceneItemEnabled: false });
      } else {
        const kind = overlay ? 'browser_source' : preset.kind;
        const inputSettings = overlay ? { url: overlayUrl, width: 1920, height: 1080, ...overlayFps, shutdown: false, restart_when_active: false }
          : { ...(kind === 'game_capture' ? { capture_mode: 'window' } : {}), window: '', priority: 1, capture_cursor: false, cursor: false, capture_audio: false };
        const result = await call('CreateInput', { ...target, inputName: name, inputKind: kind, inputSettings, sceneItemEnabled: false });
        inputIds[name] = result.inputUuid || null;
        byName.set(name, result);
      }
    }
    const { sceneItems: items } = await call('GetSceneItemList', target);
    const overlay = { ...target, sceneItemId: itemId(items, names.browser) };
    await call('SetSceneItemTransform', { ...overlay, sceneItemTransform: overlayFit });
    await call('SetSceneItemIndex', { ...overlay, sceneItemIndex: items.length - 1 });
    await call('SetSceneItemEnabled', { ...overlay, sceneItemEnabled: true });
    await arrangeCaptures(call, { ...preset, sceneIds }, source, [layout], mode);
    // Save each completed lock so a retry cannot relock an item the operator unlocked.
    for (const name of pendingLocks[layout]) {
      await call('SetSceneItemLocked', { ...target, sceneItemId: itemId(items, name), sceneItemLocked: true });
      pendingLocks[layout] = pendingLocks[layout].slice(1);
      await saveProgress();
    }
    delete pendingLocks[layout];
    remaining.delete(layout);
    if (remaining.size) await saveProgress();
  }
  return { ...preset, sceneIds, inputIds, ready: true, pendingLayouts: [], pendingLocks: {}, appliedSource, appliedMode, appliedLayoutVersion,
    lineupDirty: pending.includes('ex') ? false : preset.lineupDirty };
}

async function availableDesktopName(call, inputs, baseName) {
  const { inputKinds } = await call('GetInputKindList');
  if (!inputKinds.includes(desktopKind)) throw new ObsError('OBS 缺少音频输出采集。请在 OBS 的「设置 → 音频」启用桌面音频，再点「创建比赛场景」。');
  const { scenes } = await call('GetSceneList');
  const { groups } = await call('GetGroupList');
  const usedNames = new Set([...inputs.map(i => i.inputName), ...scenes.map(s => s.sceneName), ...groups]);
  let inputName = baseName;
  for (let n = 2; usedNames.has(inputName); n++) inputName = `${baseName} (${n})`;
  return inputName;
}

async function placeDesktopItem(call, target, sceneItemId) {
  const item = { ...target, sceneItemId };
  await call('SetSceneItemIndex', { ...item, sceneItemIndex: 0 });
  await call('SetSceneItemLocked', { ...item, sceneItemLocked: true });
}

// Global desktop devices already feed every scene. When none is configured,
// use one playback input for both layouts, including presets from older packages.
export async function ensureDesktopAudio(call, preset, remember) {
  const names = presetNames(preset);
  let saved = preset.desktopAudio;
  // Only an interrupted addition needs placement on retry. Existing outputs may
  // have been unlocked or moved in OBS, including the same input in another scene.
  const pending = preset.pendingDesktopItem;
  if (pending) {
    const target = sceneTarget(pending.layout, preset.sceneIds, names.scenes);
    if ((target.sceneUuid || null) === pending.sceneUuid) {
      const { sceneItems } = await call('GetSceneItemList', target);
      const item = sceneItems.find(i => i.inputKind === desktopKind && i.sourceName === pending.name &&
        (!pending.uuid || i.sourceUuid === pending.uuid));
      if (item) {
        await placeDesktopItem(call, target, item.sceneItemId);
        if (pending.newInput) saved = { name: item.sourceName, uuid: item.sourceUuid || null };
      }
    }
    await remember({ desktopAudio: saved, pendingDesktopItem: null });
  }
  const { desktop1, desktop2 } = await call('GetSpecialInputs');
  const globalDesktop = desktop1 || desktop2;
  if (globalDesktop && !saved) return;

  const { inputs } = await call('GetInputList');
  const owned = saved && inputs.find(input => input.inputKind === desktopKind &&
    (saved.uuid ? input.inputUuid === saved.uuid : input.inputName === saved.name));
  if (globalDesktop && !owned) return;
  const scenes = [];
  for (const layout of layouts) {
    const target = sceneTarget(layout, preset.sceneIds, names.scenes);
    const { sceneItems } = await call('GetSceneItemList', target);
    scenes.push({ layout, target, outputs: sceneItems.filter(item => item.inputKind === desktopKind) });
  }
  const existing = scenes.flatMap(scene => scene.outputs).find(item => item.sceneItemEnabled);
  let shared = owned || inputs.find(input => input.inputName === existing?.sourceName);
  for (const { layout, target, outputs } of scenes) {
    const ownItem = outputs.find(item => item.sourceName === owned?.inputName);
    const hasOtherOutput = outputs.some(item => item !== ownItem && item.sceneItemEnabled);
    const needsOutput = !globalDesktop && !hasOtherOutput;
    if (ownItem) {
      if (ownItem.sceneItemEnabled !== needsOutput) {
        await call('SetSceneItemEnabled', { ...target, sceneItemId: ownItem.sceneItemId, sceneItemEnabled: needsOutput });
      }
      continue;
    }
    if (!needsOutput) continue;

    const existingItem = shared && outputs.find(output => output.sourceName === shared.inputName);
    if (existingItem) {
      await call('SetSceneItemEnabled', { ...target, sceneItemId: existingItem.sceneItemId, sceneItemEnabled: true });
      continue;
    }
    const name = shared?.inputName ?? await availableDesktopName(call, inputs, names.desktopName);
    await remember({ pendingDesktopItem: {
      layout, sceneUuid: target.sceneUuid || null, name, uuid: shared?.inputUuid || null, newInput: !shared,
    } });
    let added;
    if (shared) {
      const source = shared.inputUuid ? { sourceUuid: shared.inputUuid } : { sourceName: shared.inputName };
      added = await call('CreateSceneItem', { ...target, ...source, sceneItemEnabled: true });
    } else {
      added = await call('CreateInput', { ...target, inputName: name, inputKind: desktopKind, inputSettings: { device_id: 'default' }, sceneItemEnabled: true });
      shared = { inputName: name, inputUuid: added.inputUuid };
      saved = { name, uuid: added.inputUuid || null };
    }
    await placeDesktopItem(call, target, added.sceneItemId);
    await remember({ desktopAudio: saved, pendingDesktopItem: null });
  }
}

// Only owned scene items are adjusted. Normal follow/reconnect and a repeated
// create skip this entirely once the saved geometry matches the session.
export async function arrangeCaptures(call, preset, source, layouts = ['regular', 'ex'], mode = '4v4') {
  const names = presetNames(preset);
  const regularCount = Math.max(1, Math.min(4, Number.parseInt(mode, 10) || 4));
  const regularSlots = modeSlots(regularCount);
  for (const layout of layouts) {
    const target = sceneTarget(layout, preset.sceneIds, names.scenes);
    const { sceneItems } = await call('GetSceneItemList', target);
    const ex = layout === 'ex';
    const positions = ex ? exPositions : regularSlots;
    const lineup = ex ? preset.lineup : regularSlots;
    const count = ex ? 3 : regularCount;
    const items = slots.map(slot => ({ slot, ...target, sceneItemId: itemId(sceneItems, names.capture(slot)) }));
    for (const { slot, ...item } of items) {
      if (!lineup.includes(slot)) await call('SetSceneItemEnabled', { ...item, sceneItemEnabled: false });
    }
    for (const [index, slot] of lineup.entries()) {
      const { sceneItemId } = items.find(item => item.slot === slot);
      const item = { ...target, sceneItemId };
      await call('SetSceneItemTransform', { ...item, sceneItemTransform: captureTransform(positions[index], source, count) });
      await call('SetSceneItemEnabled', { ...item, sceneItemEnabled: true });
    }
  }
}

export function windowOptions(items) {
  const choices = [];
  const titles = new Map();
  for (const item of items) {
    if (!item.itemEnabled || typeof item.itemValue !== 'string') continue;
    const [encodedTitle, windowClass, exe] = item.itemValue.split(':');
    if (!windowClass || !exe) continue;
    const title = encodedTitle.replaceAll('#3A', ':').replaceAll('#22', '#');
    const key = title.toLowerCase();
    titles.set(key, (titles.get(key) || 0) + 1);
    if (exe.toLowerCase() !== 'osu!.exe') continue;
    // osu!tourney can pad its titles. OBS still needs the original identifier for title matching.
    const match = /^(?:osu!\s*[-–]?\s*)?(?:tournament|tourney)\s+client\s*#?\s*(\d+)$/i.exec(title.trim());
    choices.push({ value: item.itemValue, label: title, index: match ? Number(match[1]) : null });
  }
  // OBS's "Window title must match" compares only the case-insensitive title,
  // even when the property values contain different classes or executables.
  return { choices, windows: choices.filter(w => titles.get(w.label.toLowerCase()) === 1) };
}

export async function inspectWindows(call, preset, { edit, useDesktopAudio = false, mode = '4v4' } = {}) {
  const names = presetNames(preset);
  const { propertyItems } = await call('GetInputPropertiesListPropertyItems', { inputName: names.capture('A1'), propertyName: 'window' });
  const { choices, windows } = windowOptions(propertyItems);
  const activeSlots = modeSlots(mode);
  const bindings = {};
  for (const slot of activeSlots) {
    const inputName = names.capture(slot);
    const { inputSettings, inputKind } = await call('GetInputSettings', { inputName });
    if (useDesktopAudio && inputKind === preset.kind && inputSettings.capture_audio) {
      await call('SetInputSettings', { inputName, inputSettings: { capture_audio: false }, overlay: true });
    }
    bindings[slot] = inputSettings.window || '';
  }
  const assign = async (slot, value) => {
    await call('SetInputSettings', { inputName: names.capture(slot), inputSettings: { window: value, priority: 1 }, overlay: true });
    bindings[slot] = value;
  };
  if (edit) {
    if (!activeSlots.includes(edit.slot) || typeof edit.value !== 'string' || (edit.value && !windows.some(w => w.value === edit.value))) {
      throw new ObsError('窗口列表已变化，请重新识别窗口并选择。');
    }
    if (edit.value && activeSlots.some(other => other !== edit.slot && bindings[other] === edit.value)) throw new ObsError('这个窗口已绑定到其他槽位，请先将原槽位留空。');
    await assign(edit.slot, edit.value);
  }
  const rows = [];
  for (const [index, slot] of activeSlots.entries()) {
    const candidates = choices.filter(w => w.index === index);
    const manualEmpty = preset.manualEmpty.includes(slot);
    if (!bindings[slot] && !manualEmpty && candidates.length === 1 && windows.includes(candidates[0]) && !Object.values(bindings).includes(candidates[0].value)) {
      await assign(slot, candidates[0].value);
    }
    const value = bindings[slot];
    const present = !!value && windows.some(w => w.value === value);
    const duplicate = !!value && activeSlots.some(other => other !== slot && bindings[other] === value);
    const ambiguous = value ? choices.some(w => w.value === value) && !present : candidates.length > 1 || (candidates.length === 1 && !windows.includes(candidates[0]));
    const status = duplicate ? '多个槽位使用同一窗口，请补选' : present ? '已绑定' : manualEmpty ? '手动留空'
      : ambiguous ? '窗口有歧义，请补选或关闭重名窗口' : value ? '原窗口未识别，请核对' : '未找到窗口，请补选';
    rows.push({ slot, input: names.capture(slot), value, status });
  }
  return { windows, rows };
}

export async function measureScenes(call, profile, managed) {
  const names = managed ? presetNames(profile.preset, profile) : null;
  const rows = [];
  const windows = new Map();
  for (const layout of ['regular', 'ex']) {
    const sceneName = profile[layout];
    const { sceneItems } = await call('GetSceneItemList', { sceneName });
    for (const item of sceneItems) {
      if ([desktopKind, 'wasapi_process_output_capture'].includes(item.inputKind)) continue;
      const { sceneItemTransform: t } = await call('GetSceneItemTransform', { sceneName, sceneItemId: item.sceneItemId });
      const slot = managed && slots.find(s => names.capture(s) === item.sourceName);
      if (slot && !windows.has(slot)) {
        const { inputSettings } = await call('GetInputSettings', { inputName: item.sourceName });
        windows.set(slot, inputSettings.window || null);
      }
      rows.push({ scene: sceneName, input: item.sourceName, visible: item.sceneItemEnabled,
        ...(slot ? { position: layout === 'regular' ? slot : exPositions[profile.preset.lineup.indexOf(slot)] ?? null, window: windows.get(slot) } : {}),
        sourceWidth: t.sourceWidth, sourceHeight: t.sourceHeight, x: t.positionX, y: t.positionY, alignment: t.alignment,
        scaleX: t.scaleX, scaleY: t.scaleY, boundsType: t.boundsType, boundsWidth: t.boundsWidth, boundsHeight: t.boundsHeight,
        cropLeft: t.cropLeft, cropTop: t.cropTop, cropRight: t.cropRight, cropBottom: t.cropBottom });
    }
  }
  return rows;
}
