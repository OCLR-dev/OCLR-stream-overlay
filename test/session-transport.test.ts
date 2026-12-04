import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createRenderer } from 'vue';
import { useSession } from '../ui/session.ts';
import type { Envelope } from '../ui/session.ts';

// Exercise lifecycle hooks and the actual transport callbacks, without a DOM.
function mountSession(t: TestContext, preview = false) {
  const listeners = new Map<string, Function>();
  const origin = 'http://localhost';
  const parent = { location: { origin, pathname: '/control' }, postMessage() {} };
  const window = { parent: null as unknown, addEventListener(type: string, fn: Function) { listeners.set(type, fn); }, removeEventListener(type: string) { listeners.delete(type); } };
  window.parent = preview ? parent : window;
  class FakeEventSource {
    static instance: FakeEventSource;
    listeners = new Map<string, Function>();
    onerror?: () => void;
    closed = false;
    url: string;
    constructor(url: string) { this.url = url; FakeEventSource.instance = this; }
    addEventListener(type: string, callback: Function) { this.listeners.set(type, callback); }
    close() { this.closed = true; }
    emit(type: string, data?: unknown) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const requests: { body: unknown; resolve: (value: unknown) => void }[] = [];
  const globals = { window, document: { body: { dataset: {} } }, location: { origin }, EventSource: FakeEventSource,
    fetch: (_url: string, options: { body: string }) => new Promise(resolve => { requests.push({ body: JSON.parse(options.body), resolve }); }) };
  const descriptors = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
  const renderer = createRenderer<any, any>({
    patchProp() {}, insert() {}, remove() {}, createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null
  });
  let session!: ReturnType<typeof useSession>;
  const app = renderer.createApp({ setup() { session = useSession(); return () => null; } });
  app.mount({});
  let unmounted = false;
  const unmount = () => { if (!unmounted) { app.unmount(); unmounted = true; } };
  t.after(() => {
    unmount();
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return { session, requests, unmount,
    events: () => FakeEventSource.instance,
    snapshot(value: Envelope) {
      if (preview) listeners.get('message')?.({ source: parent, origin, data: { type: 'oclr-session-preview', connection: 'synced', snapshot: value } });
      else FakeEventSource.instance.emit('snapshot', value);
    },
    reply(value: unknown, ok = true) { const request = requests.shift(); assert.ok(request); request.resolve({ ok, json: async () => value }); },
    previewDisconnect() { listeners.get('message')?.({ source: parent, origin, data: { type: 'oclr-session-preview', connection: 'disconnected' } }); }
  };
}

function envelope(seq: number, { epoch = 'server-a', id = 'match-a', version = 5, text = `chat-${seq}`, legacy = false } = {}): Envelope {
  return { ...(legacy ? {} : { snapshotOrder: { epoch, seq } }), session: { id, version },
    live: { tosu: { data: { tourney: { chat: [{ message: text }] } } } } } as Envelope;
}
const chat = (h: ReturnType<typeof mountSession>) => h.session.snapshot.value?.live.tosu.data?.tourney?.chat?.[0]?.message;

test('new SSE chat survives a delayed same-version command HTTP response', async t => {
  const h = mountSession(t); h.snapshot(envelope(1));
  const pending = h.session.command('setting');
  assert.equal(h.requests.length, 1);
  h.snapshot(envelope(3));
  const epoch = h.session.presentationEpoch.value;
  h.reply(envelope(2));
  assert.equal(await pending, true);
  assert.equal(chat(h), 'chat-3');
  assert.equal(h.session.presentationEpoch.value, epoch);
});

test('same-epoch lower or duplicate seq is rejected independently of match version', t => {
  const h = mountSession(t); h.snapshot(envelope(10));
  h.snapshot(envelope(9, { version: 100 }));
  h.snapshot(envelope(10, { text: 'duplicate' }));
  assert.equal(chat(h), 'chat-10');
  h.snapshot(envelope(11)); assert.equal(chat(h), 'chat-11');
});

for (const ok of [true, false]) test(`restarted SSE authority rejects old-process delayed HTTP (ok=${ok})`, async t => {
  const h = mountSession(t); h.snapshot(envelope(100, { version: 50 }));
  const pending = h.session.command('setting');
  h.snapshot(envelope(1, { epoch: 'server-b', version: 0, text: 'restarted' }));
  h.reply(ok ? envelope(101, { version: 51 }) : { error: { message: 'conflict' }, snapshot: envelope(101, { version: 51 }) }, ok);
  assert.equal(await pending, ok);
  assert.equal(chat(h), 'restarted');
  h.snapshot(envelope(1, { epoch: 'server-c', version: 0, text: 'another restart' }));
  assert.equal(chat(h), 'another restart');
});

for (const ok of [true, false]) test(`same-epoch HTTP snapshots cannot roll back seq even without intervening SSE (ok=${ok})`, async t => {
  const h = mountSession(t); h.snapshot(envelope(10));
  const pending = h.session.command('setting');
  h.reply(ok ? envelope(9, { version: 100 }) : { error: { message: 'conflict' }, snapshot: envelope(9, { version: 100 }) }, ok);
  assert.equal(await pending, ok);
  assert.equal(chat(h), 'chat-10');
});

test('HTTP cannot establish a foreign epoch before its authoritative stream arrives', async t => {
  const h = mountSession(t); h.snapshot(envelope(20));
  const pending = h.session.command('setting');
  h.reply(envelope(1, { epoch: 'server-b', version: 6 })); await pending;
  assert.equal(chat(h), 'chat-20');
  h.snapshot(envelope(2, { epoch: 'server-b', version: 0 }));
  assert.equal(chat(h), 'chat-2');
});

test('session switches accept a fresh revision but invalidate the old session response', async t => {
  const h = mountSession(t); h.snapshot(envelope(1, { version: 100 }));
  const pending = h.session.command('next-match');
  h.snapshot(envelope(3, { id: 'match-b', version: 0 }));
  h.reply(envelope(2, { version: 101 })); await pending;
  assert.equal(h.session.snapshot.value?.session.id, 'match-b');
  h.snapshot(envelope(4, { id: 'match-c', version: 0 }));
  assert.equal(h.session.snapshot.value?.session.id, 'match-c');
});

test('HTTP may update current data but cannot refresh transport health or presentation', async t => {
  const h = mountSession(t); h.snapshot(envelope(1));
  const epoch = h.session.presentationEpoch.value;
  t.mock.timers.tick(18000);
  const pending = h.session.command('setting');
  h.reply(envelope(2)); await pending;
  assert.equal(chat(h), 'chat-2');
  assert.equal(h.session.presentationEpoch.value, epoch);
  t.mock.timers.tick(4000);
  assert.equal(h.session.connection.value, 'disconnected', 'HTTP did not reset the SSE watchdog');
});

for (const failure of ['eventsource', 'watchdog']) test(`HTTP cannot fake recovery after ${failure} disconnect`, async t => {
  const h = mountSession(t); h.snapshot(envelope(1));
  const pending = h.session.command('setting');
  if (failure === 'eventsource') h.events().onerror?.(); else t.mock.timers.tick(22000);
  const epoch = h.session.presentationEpoch.value;
  h.reply(envelope(2)); await pending;
  assert.equal(chat(h), 'chat-1');
  assert.equal(h.session.connection.value, 'disconnected');
  assert.equal(h.session.presentationEpoch.value, epoch);
  h.events().emit('heartbeat');
  assert.equal(h.session.connection.value, 'synced');
});

test('legacy snapshots retain version checks without rejecting new sessions', async t => {
  const h = mountSession(t); h.snapshot(envelope(1, { legacy: true }));
  h.snapshot(envelope(2, { legacy: true, version: 4 })); assert.equal(chat(h), 'chat-1');
  const pending = h.session.command('setting');
  h.snapshot(envelope(3, { legacy: true }));
  h.reply(envelope(2, { legacy: true })); await pending;
  assert.equal(chat(h), 'chat-3');
  h.snapshot(envelope(4, { legacy: true, id: 'next-match', version: 0 }));
  assert.equal(chat(h), 'chat-4');
});

test('legacy command responses still enforce session.version', async t => {
  const h = mountSession(t); h.snapshot(envelope(1, { legacy: true }));
  const pending = h.session.command('setting');
  h.reply(envelope(2, { legacy: true, version: 4 })); await pending;
  assert.equal(chat(h), 'chat-1');
});

test('parent preview is authoritative, ordered and read-only across restart/session changes', async t => {
  const h = mountSession(t, true); h.snapshot(envelope(10));
  h.snapshot(envelope(9)); assert.equal(chat(h), 'chat-10');
  assert.equal(await h.session.command('setting'), false); assert.equal(h.requests.length, 0);
  h.previewDisconnect(); assert.equal(h.session.connection.value, 'disconnected');
  h.snapshot(envelope(1, { epoch: 'server-b', id: 'match-b', version: 0 }));
  assert.equal(h.session.snapshot.value?.session.id, 'match-b');
  assert.equal(h.session.connection.value, 'synced');
});

test('duplicate parent preview heartbeats keep an idle snapshot synced beyond the watchdog window', t => {
  const h = mountSession(t, true); h.snapshot(envelope(10));
  const original = h.session.snapshot.value;
  const epoch = h.session.presentationEpoch.value;
  for (let elapsed = 0; elapsed < 60000; elapsed += 5000) {
    t.mock.timers.tick(5000);
    h.snapshot(envelope(10, { text: 'duplicate must not replace snapshot' }));
    assert.equal(h.session.connection.value, 'synced');
    assert.equal(h.session.snapshot.value, original);
    assert.equal(h.session.presentationEpoch.value, epoch, 'heartbeats must not restart presentation');
  }
});

for (const failure of ['parent', 'watchdog']) test(`same-seq parent preview heartbeat recovers ${failure} disconnect without replacing snapshot`, t => {
  const h = mountSession(t, true); h.snapshot(envelope(10));
  const original = h.session.snapshot.value;
  const epoch = h.session.presentationEpoch.value;
  if (failure === 'parent') h.previewDisconnect(); else t.mock.timers.tick(22000);
  assert.equal(h.session.connection.value, 'disconnected');
  h.snapshot(envelope(9));
  assert.equal(h.session.connection.value, 'disconnected', 'older seq cannot recover transport');
  assert.equal(h.session.snapshot.value, original);
  h.snapshot(envelope(10, { text: 'duplicate must not replace snapshot' }));
  assert.equal(h.session.connection.value, 'synced');
  assert.equal(h.session.snapshot.value, original);
  assert.equal(h.session.presentationEpoch.value, epoch + 1, 'recovery starts one presentation epoch');
  t.mock.timers.tick(20000);
  assert.equal(h.session.connection.value, 'synced', 'recovery refreshed lastReceived');
  h.snapshot(envelope(10));
  assert.equal(h.session.presentationEpoch.value, epoch + 1, 'later heartbeats do not repeat recovery');
});

for (const ok of [true, false]) test(`disposed useSession ignores pending HTTP and queued stream callbacks (ok=${ok})`, async t => {
  const h = mountSession(t); h.snapshot(envelope(1));
  const pending = h.session.command('setting');
  h.unmount(); assert.equal(h.events().closed, true);
  const before = { snapshot: h.session.snapshot.value, connection: h.session.connection.value, epoch: h.session.presentationEpoch.value, error: h.session.error.value };
  h.snapshot(envelope(3)); h.events().emit('heartbeat'); h.events().onerror?.();
  h.reply(ok ? envelope(2) : { error: { message: 'late failure' }, snapshot: envelope(2) }, ok);
  assert.equal(await pending, ok);
  assert.deepEqual({ snapshot: h.session.snapshot.value, connection: h.session.connection.value, epoch: h.session.presentationEpoch.value, error: h.session.error.value }, before);
  assert.equal(await h.session.command('setting'), false);
});
