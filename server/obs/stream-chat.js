import { ObsError } from './socket.js';
import { showcaseNames } from './showcase.js';

const sourceName = 'Overlay · 直播间弹幕';
const legacySourceName = 'OCLR · 直播间弹幕';
// Inside the 420×138 STREAM CHAT fieldset on the 1920×1080 broadcast canvas.
const width = 398;
const height = 112;
const transform = { alignment: 5, positionX: 1481, positionY: 950, scaleX: 1, scaleY: 1, boundsType: 'OBS_BOUNDS_NONE' };
const legacyCss = `html, body, #app, yt-live-chat-renderer { background: transparent !important; margin: 0; overflow: hidden; }
yt-live-chat-renderer { --yt-live-chat-background-color: transparent; }
yt-live-chat-ticker-renderer, #author-photo { display: none !important; }
yt-live-chat-text-message-renderer { padding: 0 2px !important; }
#author-name, #message { font: 600 16px/21px sans-serif !important; text-shadow: 0 1px 2px #140c24; }
#author-name { color: #dac1ff !important; }
#message { color: #faf6ff !important; font-weight: 400 !important; }`;
// Hide the inner scroller's native track without disabling automatic message scrolling.
const scrollbarCss = `${legacyCss}
yt-live-chat-renderer { --scrollbar-width: 0px !important; }
#item-scroller { scrollbar-width: none !important; padding-right: 0 !important; }
::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }`;
const baseCss = `${scrollbarCss}
yt-live-chat-text-message-renderer { background: transparent !important; padding: 2px 2px !important; }
#author-photo { display: inline-flex !important; width: 20px !important; height: 20px !important; min-width: 20px !important; margin: 0 6px 0 0 !important; border-radius: 50% !important; overflow: hidden !important; }
#author-photo img { width: 100% !important; height: 100% !important; object-fit: cover; }
yt-live-chat-author-chip, #author-name { background: transparent !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; }
#author-name { padding: 0 !important; }
#author-name, #message { text-shadow: none !important; }
#message { overflow-wrap: anywhere; }`;
// Match Chat animates each new row in Vue. blivechat already glides the list
// upward with its own translateY, so this CSS only gives the new row the same
// fade-in instead of changing the scroll source.
const legacyEntryCss = `
yt-live-chat-text-message-renderer, yt-live-chat-paid-message-renderer, yt-live-chat-membership-item-renderer { animation: oclr-chat-line-in 280ms cubic-bezier(.2, .7, .3, 1) backwards; }
@keyframes oclr-chat-line-in {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  yt-live-chat-text-message-renderer, yt-live-chat-paid-message-renderer, yt-live-chat-membership-item-renderer { animation: none; }
}`;
const legacyAnimatedCss = `${baseCss}${legacyEntryCss}`;
const entryCss = legacyEntryCss.replaceAll('oclr-chat-line-in', 'stream-chat-line-in');
const prevAnimatedCss = `${baseCss}${entryCss}`;
const neutralThemeCss = `
#author-name { color: #93c5fd !important; }
#message { color: #f3f4f6 !important; }`;
const css = `${prevAnimatedCss}${neutralThemeCss}`;
// Upgrade our own earlier presets once, but never overwrite operator CSS.
const presets = [css, prevAnimatedCss, legacyAnimatedCss, baseCss, scrollbarCss, legacyCss];
const upgrades = [prevAnimatedCss, legacyAnimatedCss, baseCss, scrollbarCss, legacyCss];

export function chatIdentityCode(value) {
  const code = typeof value === 'string' ? value.trim() : '';
  if (!/^[0-9A-Z]{12,14}$/.test(code)) throw new ObsError('请粘贴完整的直播身份码，由 12 至 14 位大写字母或数字组成。');
  return code;
}

function roomUrl(code) {
  return `https://blive.chat/room/${chatIdentityCode(code)}?roomKeyType=2`;
}

export async function ensureStreamChat(call, profile, save) {
  let chat = { ...profile.streamChat, items: { ...profile.streamChat.items } };
  const url = roomUrl(chat.code);
  const checkpoint = async change => {
    chat = { ...chat, ...change };
    await save(chat);
  };
  const { inputs } = await call('GetInputList');
  const scenes = [];
  const targets = ['regular', 'ex'].filter(layout => profile[layout]).map(layout => ({ name: profile[layout], uuid: profile.sceneIds?.[layout] }));
  if (profile.showcase?.ready) targets.push({ name: showcaseNames(profile.showcase).scene, uuid: profile.showcase.sceneUuid });
  for (const { name: sceneName, uuid } of targets) {
    const sceneUuid = uuid || null;
    const target = sceneUuid ? { sceneUuid } : { sceneName };
    const { sceneItems } = await call('GetSceneItemList', target);
    scenes.push({ scene: sceneUuid || sceneName, sceneName, target, sceneItems });
  }
  const settings = new Map();
  const readSettings = async input => {
    if (!settings.has(input.inputName)) {
      const { inputSettings } = await call('GetInputSettings', { inputName: input.inputName });
      settings.set(input.inputName, inputSettings);
    }
    return settings.get(input.inputName);
  };
  // OBS input lists belong to the active collection; the controller guards
  // every RPC against collection changes while this operation is in flight.
  let input = chat.uuid && inputs.find(item => item.inputUuid === chat.uuid && item.inputKind === 'browser_source');
  if (!input && !chat.uuid && chat.name) {
    const saved = inputs.find(item => item.inputName === chat.name && item.inputKind === 'browser_source');
    if (saved) {
      const inputSettings = await readSettings(saved);
      const knownItem = scenes.some(({ scene, sceneItems }) => sceneItems.some(item =>
        item.sourceName === saved.inputName && chat.items[scene]?.id === item.sceneItemId));
      const hasPresetSettings = presets.includes(inputSettings.css) && /^https:\/\/blive\.chat\/room\/[0-9A-Z]{12,14}\?roomKeyType=2$/.test(inputSettings.url);
      if (knownItem || hasPresetSettings) input = saved;
    }
  }
  if (!input) {
    const preferred = chat.name ? [chat.name] : [sourceName, legacySourceName];
    const browsers = inputs.filter(item => item.inputKind === 'browser_source');
    const candidates = [
      ...preferred.flatMap(target => browsers.filter(item => item.inputName === target)),
      ...browsers.filter(item => !preferred.includes(item.inputName)),
    ];
    for (const candidate of candidates) {
      if ((await readSettings(candidate)).url === url) { input = candidate; break; }
    }
  }
  let name = input?.inputName || chat.name || sourceName;
  if (!input) {
    const { groups } = await call('GetGroupList');
    const { scenes: allScenes } = await call('GetSceneList');
    const occupied = new Set([...inputs.map(item => item.inputName), ...groups, ...allScenes.map(scene => scene.sceneName)]);
    const base = name;
    for (let n = 2; occupied.has(name); n++) name = `${base} (${n})`;
  }
  for (const scene of scenes) {
    const matches = scene.sceneItems.filter(item => item.sourceName === name);
    if (matches.length > 1) throw new ObsError(`「${scene.sceneName}」里有多个直播间弹幕场景项，请在 OBS 保留一项后重试。`);
    scene.item = matches[0];
  }
  if (input) {
    const inputSettings = await readSettings(input);
    const updates = {};
    if (inputSettings.url !== url) updates.url = url;
    // Upgrade only our original preset; retain CSS customized by the operator.
    if (upgrades.includes(inputSettings.css)) updates.css = css;
    if (Object.keys(updates).length) await call('SetInputSettings', { inputName: name, inputSettings: updates, overlay: true });
  }
  for (const { scene, target, item } of scenes) {
    if (item && chat.items[scene]?.id === item.sceneItemId) continue;
    let id = item?.sceneItemId;
    if (!input) {
      // Persist intent before creation. A timeout may mean OBS created the input already.
      await checkpoint({ name, uuid: null, items: {} });
      const result = await call('CreateInput', { ...target, inputName: name, inputKind: 'browser_source',
        inputSettings: { url, width, height, css, shutdown: false, restart_when_active: false }, sceneItemEnabled: false });
      input = { inputName: name, inputUuid: result.inputUuid };
      id = result.sceneItemId;
      await checkpoint({ uuid: result.inputUuid || null });
    } else if (!item) {
      const source = input.inputUuid ? { sourceUuid: input.inputUuid } : { sourceName: name };
      const added = await call('CreateSceneItem', { ...target, ...source, sceneItemEnabled: false });
      id = added.sceneItemId;
    }
    const placed = { ...target, sceneItemId: id };
    await call('SetSceneItemTransform', { ...placed, sceneItemTransform: transform });
    // OBS creates scene items at the top. An interrupted creation may have left it below the overlay.
    const { sceneItems } = await call('GetSceneItemList', target);
    await call('SetSceneItemIndex', { ...placed, sceneItemIndex: sceneItems.length - 1 });
    await call('SetSceneItemLocked', { ...placed, sceneItemLocked: true });
    await call('SetSceneItemEnabled', { ...placed, sceneItemEnabled: true });
    await checkpoint({ items: { ...chat.items, [scene]: { id } } });
  }
  if (chat.pending || chat.name !== name || chat.uuid !== (input.inputUuid || null)) {
    await checkpoint({ name, uuid: input.inputUuid || null, pending: false });
  }
}
