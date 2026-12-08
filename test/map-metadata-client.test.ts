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
import * as prismTransition from '../ui/prismTransition.ts';

const { LOCAL_METADATA_RETRY_MS, mapFileMetadata, onLocalMetadataUpdate } = mapMetadata;

test('metadata failures can recover; concurrent and successful reads remain shared', async t => {
  let requests = 0;
  const id = 900001;
  let recover = false;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    if (!recover) return new Response('', { status: 503 });
    return Response.json({ beatmapId: id, source: 'osu-file', calculation: { mod: 'NM', stars: 5.25 } });
  });
  const first = mapFileMetadata(id, 'NM');
  assert.equal(mapFileMetadata(id, 'NM'), first);
  assert.equal(await first, null);
  recover = true;
  const retry = await mapFileMetadata(id, 'NM');
  assert.equal(retry?.calculation?.stars, 5.25);
  assert.equal(requests, 2);
  assert.equal(await mapFileMetadata(id, 'NM'), retry);
  assert.equal(requests, 2);
});

test('network, invalid JSON and wrong-map responses do not leave permanent negative entries', async t => {
  for (const failure of ['network', 'json', 'map']) {
    const id = { network: 900002, json: 900003, map: 900004 }[failure]!;
    let requests = 0;
    const mock = t.mock.method(globalThis, 'fetch', async () => {
      if (++requests === 1) {
        if (failure === 'network') throw new Error('offline');
        if (failure === 'json') return new Response('invalid JSON');
        return Response.json({ beatmapId: id + 1, source: 'osu-file' });
      }
      return Response.json({ beatmapId: id, source: 'osu-file' });
    });
    assert.equal(await mapFileMetadata(id, 'NM'), null);
    assert.equal((await mapFileMetadata(id, 'NM'))?.beatmapId, id);
    assert.equal(requests, 2);
    mock.mock.restore();
  }
});

test('live source keys isolate cache by checksum and bypass stuck remote pool-preload requests', async t => {
  const id = 900010;
  const md5A = 'a'.repeat(32);
  const md5B = 'b'.repeat(32);
  let releaseRemote!: () => void;
  const remoteGate = new Promise<void>(resolve => { releaseRemote = resolve; });
  let stage: 'remote-stuck' | 'local-a' | 'local-b' = 'remote-stuck';
  let requests = 0;

  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    if (stage === 'remote-stuck') {
      await remoteGate;
      return new Response('', { status: 503 });
    }
    const ar = stage === 'local-a' ? 9 : 9.8;
    const fileMd5 = stage === 'local-a' ? md5A : md5B;
    return Response.json({ beatmapId: id, source: 'osu-file', fileOrigin: 'tosu-local', fileMd5, stats: { ar } });
  });

  // Pool preload starts an offline/stuck remote request (and even saturates the 2-slot background queue).
  const stuckPool1 = mapFileMetadata(id, 'HR');
  const stuckPool2 = mapFileMetadata(900011, 'HR');
  const stuckPool3 = mapFileMetadata(900012, 'HR');

  // Room selects map locally with checksum A: must NOT reuse stuckPool1 or wait behind stuckPool2/3.
  stage = 'local-a';
  const localA = await mapFileMetadata(id, 'HR', `live:${md5A}`);
  assert.equal(localA?.stats?.ar, 9);

  // Checksum changes to B: must fetch fresh instead of returning checksum A's cached metadata.
  stage = 'local-b';
  const localB = await mapFileMetadata(id, 'HR', `live:${md5B}`);
  assert.equal(localB?.stats?.ar, 9.8);
  assert.ok(requests >= 4);

  // Release the stuck remote requests cleanly.
  stage = 'remote-stuck';
  releaseRemote();
  assert.equal(await stuckPool1, null);
  await Promise.all([stuckPool2, stuckPool3]);
});

test('remote fallbacks and unversioned live reads are never permanently cached as local metadata, and verified local reads notify subscribers', async t => {
  const id = 900020;
  const md5 = 'c'.repeat(32);
  let mode: 'remote-fallback' | 'local-recovered' | 'unversioned-1' | 'unversioned-2' = 'remote-fallback';
  let requests = 0;
  const updates: Array<{ id: number; mod: string; cs: number | undefined }> = [];
  const stop = onLocalMetadataUpdate((beatmapId, mod, metadata) => {
    updates.push({ id: beatmapId, mod, cs: metadata.calculation?.cs });
  });
  t.after(stop);

  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    if (mode === 'remote-fallback') {
      return Response.json({ beatmapId: id, source: 'osu-file', fileOrigin: 'osu-remote', fileMd5: 'd'.repeat(32), calculation: { mod: 'HR', cs: 5.2 } });
    }
    if (mode === 'local-recovered') {
      return Response.json({ beatmapId: id, source: 'osu-file', fileOrigin: 'tosu-local', fileMd5: md5, calculation: { mod: 'HR', cs: 6.5 } });
    }
    const cs = mode === 'unversioned-1' ? 5.2 : 6.5;
    return Response.json({ beatmapId: id, source: 'osu-file', fileOrigin: 'tosu-local', calculation: { mod: 'HR', cs } });
  });

  // 1. Live request gets remote fallback (CS 5.2): must NOT stay cached under live:md5 or emit local sync.
  const fallback = await mapFileMetadata(id, 'HR', `live:${md5}`);
  assert.equal(fallback?.calculation?.cs, 5.2);
  assert.equal(updates.length, 0);

  // 2. Local tosu recovers with same checksum: next request fetches fresh, caches CS 6.5, and notifies subscribers.
  mode = 'local-recovered';
  const recovered = await mapFileMetadata(id, 'HR', `live:${md5}`);
  assert.equal(recovered?.calculation?.cs, 6.5);
  assert.equal(requests, 2);
  assert.deepEqual(updates, [{ id, mod: 'HR', cs: 6.5 }]);

  // 3. Subsequent read for same verified local MD5 hits cache without re-fetching.
  assert.equal((await mapFileMetadata(id, 'HR', `live:${md5}`))?.calculation?.cs, 6.5);
  assert.equal(requests, 2);

  // 4. Unversioned live: reads without MD5 never cache across calls.
  mode = 'unversioned-1';
  assert.equal((await mapFileMetadata(id, 'HR', 'live:'))?.calculation?.cs, 5.2);
  mode = 'unversioned-2';
  assert.equal((await mapFileMetadata(id, 'HR', 'live:'))?.calculation?.cs, 6.5);
  assert.equal(requests, 4);
});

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
const visitNodes = (el: HostNode): HostNode[] => [el, ...el.children.flatMap(visitNodes)];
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
  Vue, mapMetadata, mapParameters, mapStats, modColors, prismTransition,
  motion: { vEmphasize: {} },
  useOverlayMod: { useOverlay: () => Vue.inject(overlayKey) },
  MapArtwork: StubArtwork,
});
const MapInfoCardComponent = compileComponent('../ui/components/MapInfoCard.vue', 'map-info-card-test', {
  Vue, mapMetadata, mapParameters, mapStats, modColors,
  MapArtwork: StubArtwork,
});

const flushAsync = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await Vue.nextTick();
};

test('MapColumns does not re-fetch metadata across unchanged live frames when falling back or failing', async t => {
  const OriginalResizeObserver = globalThis.ResizeObserver;
  class NoopResizeObserver { observe() {} disconnect() {} }
  globalThis.ResizeObserver = NoopResizeObserver as unknown as typeof ResizeObserver;
  t.after(() => { globalThis.ResizeObserver = OriginalResizeObserver; });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  for (const scenario of ['remote-fallback', 'offline-failure'] as const) {
    const id = scenario === 'remote-fallback' ? 900101 : 900102;
    const md5A = (scenario === 'remote-fallback' ? '1' : '2').repeat(32);
    const md5B = (scenario === 'remote-fallback' ? '3' : '4').repeat(32);
    let requests = 0;
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
      requests++;
      if (scenario === 'offline-failure') return new Response('', { status: 503 });
      return Response.json({
        beatmapId: id, source: 'osu-file', fileOrigin: 'osu-remote', fileMd5: '9'.repeat(32),
        calculation: { mod: 'NM', stars: 5.5, cs: 4, hp: 5, ar: 9, od: 8, clockRate: 1, bpm: { min: 180, max: 180 } },
      });
    });

    const entry = {
      id: 'nm1', beatmapId: id, mod: 'NM', label: 'NM1', title: 'Map', artist: 'Artist', difficulty: 'Insane',
      status: 'open', actionTeam: null, winnerTeam: null, current: false, statusLabel: '',
    };
    const view = Vue.shallowRef({
      pool: [entry],
      names: { a: 'Red', b: 'Blue' },
      liveBeatmap: { id, checksum: md5A },
      scoreA: '0',
    });
    const root = hostNode('root');
    const app = hostRenderer.createApp({
      setup() {
        Vue.provide(overlayKey, { view, state: Vue.reactive({ scene: 'mappool' }), displayedScene: Vue.ref('mappool'), prism: { active: Vue.ref(false), direction: Vue.ref('to-playing') }, motionScope: Vue.ref('s'), motionReady: Vue.ref(true) });
        return () => Vue.h(MapColumnsComponent);
      },
    });
    app.mount(root);
    await flushAsync();
    assert.equal(requests, 1);

    // 10 consecutive data frames with unchanged beatmap ID and checksum must trigger 0 extra requests.
    for (let frame = 1; frame <= 10; frame++) {
      view.value = {
        ...view.value,
        scoreA: String(frame * 10000),
        pool: [{ ...entry }],
        liveBeatmap: { id, checksum: md5A },
      };
      await flushAsync();
    }
    assert.equal(requests, 1, `${scenario}: unchanged frames must not bypass the 5s retry interval`);

    // After LOCAL_METADATA_RETRY_MS (5s), exactly one retry occurs.
    t.mock.timers.tick(LOCAL_METADATA_RETRY_MS);
    await flushAsync();
    assert.equal(requests, 2, `${scenario}: live retry should occur at LOCAL_METADATA_RETRY_MS`);

    // Checksum change triggers an immediate fresh request.
    view.value = { ...view.value, liveBeatmap: { id, checksum: md5B } };
    await flushAsync();
    assert.equal(requests, 3);

    app.unmount();
    fetchMock.mock.restore();
  }
});

test('MapInfoCard retries live local failures at 5s and immediately syncs when local metadata recovers', async t => {
  const OriginalResizeObserver = globalThis.ResizeObserver;
  class NoopResizeObserver { observe() {} disconnect() {} }
  globalThis.ResizeObserver = NoopResizeObserver as unknown as typeof ResizeObserver;
  t.after(() => { globalThis.ResizeObserver = OriginalResizeObserver; });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // 1. Offline failure on live beatmap retries after LOCAL_METADATA_RETRY_MS (5s), not 65s.
  {
    const id = 900103;
    const md5 = '5'.repeat(32);
    let recovered = false;
    let requests = 0;
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
      requests++;
      if (!recovered) return new Response('', { status: 503 });
      return Response.json({
        beatmapId: id, source: 'osu-file', fileOrigin: 'tosu-local', fileMd5: md5,
        title: 'Recovered', artist: 'Artist', difficulty: 'Expert',
        calculation: { mod: 'NM', stars: 6.2, cs: 4.5, hp: 6, ar: 9.5, od: 8.5, clockRate: 1, bpm: { min: 190, max: 190 } },
      });
    });

    const source = Vue.shallowRef({
      shared: true,
      currentMap: { id: 'nm1', beatmapId: id, mod: 'NM', label: 'NM1', title: 'Recovered', artist: 'Artist', difficulty: 'Expert' },
      parameterMode: 'official' as const,
      mapParameters: { id, checksum: md5, stats: null, time: { lastObject: 120000 } },
    });
    const root = hostNode('root');
    const app = hostRenderer.createApp({
      setup: () => () => Vue.h(MapInfoCardComponent, { source: source.value }),
    });
    app.mount(root);
    await flushAsync();
    const starText = () => textOf(visitNodes(root).find(n => n.props.class === 'map-star-slot')!).trim();
    assert.match(starText(), /—$/);
    assert.equal(requests, 1);

    recovered = true;
    t.mock.timers.tick(LOCAL_METADATA_RETRY_MS);
    assert.equal(requests, 2);
    await mapFileMetadata(id, 'NM', `live:${md5}`);
    await Vue.nextTick();
    assert.match(starText(), /6\.2$/);

    // Once recovered locally, no further retry timers fire.
    t.mock.timers.tick(65000);
    await flushAsync();
    assert.equal(requests, 2);

    app.unmount();
    fetchMock.mock.restore();
  }

  // 2. When local metadata recovers via another caller (e.g. MapColumns), MapInfoCard updates immediately without waiting for its own retry timer.
  {
    const id = 900104;
    const md5 = '6'.repeat(32);
    let recovered = false;
    let requests = 0;
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
      requests++;
      if (!recovered) return new Response('', { status: 503 });
      return Response.json({
        beatmapId: id, source: 'osu-file', fileOrigin: 'tosu-local', fileMd5: md5,
        title: 'Synced', artist: 'Artist', difficulty: 'Extra',
        calculation: { mod: 'NM', stars: 6.2, cs: 4.2, hp: 5.5, ar: 9.4, od: 8.8, clockRate: 1, bpm: { min: 185, max: 185 } },
      });
    });

    const source = Vue.shallowRef({
      shared: true,
      currentMap: { id: 'nm1', beatmapId: id, mod: 'NM', label: 'NM1', title: 'Synced', artist: 'Artist', difficulty: 'Extra' },
      parameterMode: 'official' as const,
      mapParameters: { id, checksum: md5, stats: null, time: { lastObject: 120000 } },
    });
    const root = hostNode('root');
    const app = hostRenderer.createApp({
      setup: () => () => Vue.h(MapInfoCardComponent, { source: source.value }),
    });
    app.mount(root);
    await flushAsync();
    const starText = () => textOf(visitNodes(root).find(n => n.props.class === 'map-star-slot')!).trim();
    assert.match(starText(), /—$/);
    assert.equal(requests, 1);

    // Local file recovers and another component (e.g. MapColumns) loads it before MapInfoCard's timer fires.
    recovered = true;
    const loaded = await mapFileMetadata(id, 'NM', `live:${md5}`);
    assert.equal(loaded?.calculation?.stars, 6.2);
    await flushAsync();
    assert.match(starText(), /6\.2$/);
    assert.equal(requests, 2);

    // MapInfoCard cancelled its retry timer upon receiving the synced local update.
    t.mock.timers.tick(LOCAL_METADATA_RETRY_MS);
    await flushAsync();
    assert.equal(requests, 2);

    app.unmount();
    fetchMock.mock.restore();
  }
});
