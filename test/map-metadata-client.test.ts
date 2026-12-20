import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, compileScript } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import * as mapMetadata from '../ui/mapMetadata.ts';
import * as mapParameters from '../ui/mapParameters.ts';
import * as mapStats from '../ui/mapStats.ts';
import * as modColors from '../ui/modColors.ts';
import * as poolDisplay from '../ui/poolDisplay.ts';
import * as prismTransition from '../ui/prismTransition.ts';
import { usePrismSceneTransition } from '../ui/usePrismTransition.ts';

type HostNode = { tag: string; text: string; props: Record<string, unknown>; children: HostNode[]; parent: HostNode | null; querySelectorAll: () => HostNode[] };
const hostNode = (tag: string, text = ''): HostNode => ({ tag, text, props: {}, children: [], parent: null, querySelectorAll: () => [] });
function detachNode(child: HostNode) {
  if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
  child.parent = null;
}
const hostRenderer = Vue.createRenderer<HostNode, HostNode>({
  createElement: tag => hostNode(tag),
  createText: text => hostNode('#text', text),
  createComment: text => hostNode('#comment', text),
  setText: (el, text) => { el.text = text; },
  setElementText: (el, text) => {
    for (const child of el.children) child.parent = null;
    el.children = [];
    el.text = text;
  },
  patchProp: (el, key, _prev, value) => { el.props[key] = value; },
  insert(child, parent, anchor = null) {
    detachNode(child);
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, child);
    child.parent = parent;
  },
  remove: detachNode,
  parentNode: child => child.parent,
  nextSibling: child => child.parent?.children[child.parent.children.indexOf(child) + 1] ?? null,
});
const textOf = (el: HostNode): string => el.text + el.children.map(textOf).join('');

function compileComponent(relativePath: string, id: string, deps: Record<string, unknown>) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const { descriptor } = parse(source);
  const compiled = ts.transpileModule(compileScript(descriptor, { id, inlineTemplate: true }).content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText
    .replace(/import\s*\{([^}]+)\}\s*from\s*["']vue["'];?/g, (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = Vue;`)
    .replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/mapMetadata["'];?/g, (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = mapMetadata;`)
    .replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/mapParameters["'];?/g, (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = mapParameters;`)
    .replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/mapStats["'];?/g, (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = mapStats;`)
    .replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/modColors["'];?/g, (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = modColors;`)
    .replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/poolDisplay["'];?/g, (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = poolDisplay;`)
    .replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/motion["'];?/g, (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = motion;`)
    .replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/prismTransition["'];?/g, (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = prismTransition;`)
    .replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/useOverlay["'];?/g, (_, names) => `const {${names.replace(/\bas\b/g, ':')}} = useOverlayMod;`)
    .replace(/import\s+MapArtwork\s+from\s+["']\.\/MapArtwork\.vue["'];?/g, '')
    .replace('export default', 'return');
  const keys = Object.keys(deps);
  return new Function(...keys, compiled)(...keys.map(key => deps[key]));
}

const overlayKey = Symbol('map-metadata-component-test');
const StubArtwork = Vue.defineComponent({ name: 'MapArtwork', render: () => null });
const MapColumnsComponent = compileComponent('../ui/components/MapColumns.vue', 'map-columns-test', {
  Vue, mapMetadata, mapParameters, mapStats, modColors, poolDisplay, prismTransition,
  motion: { vEmphasize: {} },
  useOverlayMod: { useOverlay: () => Vue.inject(overlayKey) },
  MapArtwork: StubArtwork,
});
const MapInfoCardComponent = compileComponent('../ui/components/MapInfoCard.vue', 'map-info-card-test', {
  Vue, mapMetadata, mapParameters, mapStats, modColors, poolDisplay,
  MapArtwork: StubArtwork,
});

const flushAsync = async () => {
  await new Promise(resolve => setImmediate(resolve));
  await Vue.nextTick();
};

test('pool, Pick, Ready, Prism, Playing, Ranking and return read one HD result on every render', async t => {
  const previous = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} } as unknown as typeof ResizeObserver;
  t.after(() => { globalThis.ResizeObserver = previous; });
  const entry = { id: 'hd1', beatmapId: 4603304, mod: 'HD', label: 'HD1', title: 'Haru', artist: 'Yorushika',
    difficulty: "Chitose's Extra", status: 'open', actionTeam: null, winnerTeam: null, current: false };
  const fileMd5 = '045529f5418a70386d7a99c763f00bae';
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return Response.json({ beatmapId: entry.beatmapId, source: 'osu-file', fileMd5, calculation: { mod: 'HD',
      stars: 6.38786216497044, cs: 4, hp: 5, ar: 9, od: 8, clockRate: 1, bpm: { min: 180, max: 180 } } });
  });
  const files = { '4603304:HD': fileMd5 };
  t.after(mapMetadata.syncPoolMetadata(files));
  await flushAsync();
  const scene = Vue.ref<'mappool' | 'playing'>('mappool');
  const view = Vue.shallowRef<any>({ shared: true, pool: [entry], currentMap: entry, parameterMode: 'official',
    names: { a: 'Red', b: 'Blue' }, mapParameters: null });
  const motionScope = Vue.ref('match');
  const motionReady = Vue.ref(true);
  const root = hostNode('root');
  let prism: ReturnType<typeof usePrismSceneTransition>;
  const app = hostRenderer.createApp({
    setup() {
      prism = usePrismSceneTransition({ targetScene: scene, motionScope, motionReady, calloutSource: Vue.computed(() => view.value) });
      Vue.provide(overlayKey, { view, displayedScene: prism.displayedScene, prism, motionScope, motionReady });
      return () => Vue.h('div', [Vue.h(MapColumnsComponent), Vue.h(MapInfoCardComponent, { source: view.value })]);
    },
  });
  app.mount(root);
  t.after(() => app.unmount());
  const verify = () => assert.equal(textOf(root).split('6.39').length, 3, textOf(root));
  verify();
  for (const phase of ['pick', 'ready', 'playing', 'ranking', 'mappool']) {
    const live = { id: entry.beatmapId, checksum: fileMd5, stats: { stars: { total: 6.05 } } };
    view.value = { ...view.value, phase, liveBeatmap: live, mapParameters: live };
    if (phase === 'playing') {
      scene.value = 'playing';
      assert.match(prism!.callout.value.subtitle, /★ 6\.39/);
    }
    if (phase === 'mappool') scene.value = 'mappool';
    verify();
    await Vue.nextTick();
    verify();
  }
  assert.equal(requests, 1);
  assert.equal(mapMetadata.poolMetadata({ ...entry, mod: 'NM' }), null);
});

test('late old reads cannot overwrite a new digest and a partial result can recover', async t => {
  const entry = { beatmapId: 123, mod: 'FM' };
  const a = 'a'.repeat(32), b = 'b'.repeat(32);
  const reply = (fileMd5: string, stars: number | null) => Response.json({ beatmapId: 123, fileMd5,
    source: 'osu-file', calculation: { mod: 'NM', stars } });
  const old = Promise.withResolvers<Response>();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 1) return old.promise;
    return reply(b, calls === 2 ? null : 6);
  });
  const stop = mapMetadata.syncPoolMetadata({ '123:NM': a });
  stop();
  old.resolve(reply(a, 5));
  await flushAsync();
  assert.equal(mapMetadata.poolMetadata(entry), null);
  const partial = mapMetadata.syncPoolMetadata({ '123:NM': b + '-partial' });
  t.after(partial);
  await flushAsync();
  assert.equal(mapMetadata.poolMetadata(entry)?.calculation?.stars, null);
  partial();
  t.after(mapMetadata.syncPoolMetadata({ '123:NM': b }));
  await flushAsync();
  assert.equal(mapMetadata.poolMetadata(entry)?.calculation?.stars, 6);
});

test('MapInfoCard hides TB decider pick badge and top bar during warmup, and shows them in live TB', async t => {
  const tbEntry = { id: 'tb', beatmapId: 999, mod: 'TB', label: 'TB1', title: 'Decider Song', artist: 'Artist', difficulty: 'TB' };
  const source = Vue.ref({
    shared: true,
    warmup: true,
    currentMap: tbEntry,
    pool: [tbEntry],
    mod: 'TB',
    parameterMode: 'official' as const,
    mapParameters: null,
    pickTeam: null,
    pickTeamName: null,
  });
  const root = hostNode('root');
  const app = hostRenderer.createApp({
    setup() {
      return () => Vue.h(MapInfoCardComponent, { source: source.value });
    },
  });
  app.mount(root);
  t.after(() => app.unmount());

  const card = () => root.children[0] as any;
  assert.equal(card().props['data-has-pick'], '0');
  assert.equal(card().props['data-tb-decider'], '0');
  assert.doesNotMatch(textOf(root), /DECIDER/);

  source.value = { ...source.value, warmup: false };
  await Vue.nextTick();
  assert.equal(card().props['data-has-pick'], '1');
  assert.equal(card().props['data-tb-decider'], '1');
  assert.match(textOf(root), /DECIDER/);
});
