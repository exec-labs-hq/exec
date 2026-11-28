import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error plain JS module bundled into the optional component
import { BOOT_TIMEOUT_MS, createRealmClient, DISPOSE_ACK_MS } from '../../scripts/motion3d-bridge/realm-client.js';

type Msg = Record<string, unknown>;
interface Frame { src: string; contentWindow: { postMessage: (m: Msg) => void }; setAttribute: () => void; style: Record<string, string>; tabIndex: number }

/** Manual clock plus a fake document/window pair; the fake realm replies per the host/realm protocol. */
function rig(opts: { boot?: boolean; ackDispose?: boolean; token?: string } = {}) {
  const { boot = true, ackDispose = true } = opts;
  let now = 0, nextId = 1, tokenSeq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const listeners = new Set<(ev: { source: unknown; data: Msg }) => void>();
  const live = new Set<object>(), frames: Frame[] = [], sent: Msg[] = [];
  const win = {
    addEventListener: (_t: string, fn: never) => listeners.add(fn),
    removeEventListener: (_t: string, fn: never) => listeners.delete(fn),
  };
  const dispatch = (source: unknown, data: Msg) => { for (const fn of [...listeners]) fn({ source, data }); };
  const tokens = new WeakMap<Frame, string>();
  const doc = {
    body: { appendChild: (n: object) => live.add(n) },
    createElement: (tag: string) => {
      if (tag === 'div') {
        const el = { style: {}, attachShadow: () => ({ appendChild: () => {} }), remove: () => { live.delete(el); } };
        return el;
      }
      const frame: Frame = {
        src: '', style: {}, tabIndex: 0, setAttribute: () => {},
        contentWindow: {
          postMessage: (m: Msg) => {
            sent.push(m);
            if (m.type === 'init' && typeof m.token === 'string' && !tokens.has(frame)) tokens.set(frame, m.token);
            const tok = tokens.get(frame);
            if (!tok || m.token !== tok) return;
            const reply = (d: Msg) => dispatch(frame.contentWindow, { source: 'exec-motion3d-realm', token: tok, ...d });
            if (m.type === 'init') queueMicrotask(() => reply({ type: 'init-ok', epoch: m.epoch }));
            if (m.type === 'dispose' && ackDispose) queueMicrotask(() => reply({ type: 'disposed', epoch: m.epoch }));
          },
        },
      };
      let src = '';
      Object.defineProperty(frame, 'src', {
        get: () => src,
        set: (v: string) => {
          assert.equal(v.includes('#'), false, 'wry WKURLSchemeHandler rejects #fragment URIs with 404');
          src = v;
          frames.push(frame);
          if (boot) queueMicrotask(() => dispatch(frame.contentWindow, { source: 'exec-motion3d-realm', type: 'boot' }));
        },
      });
      return frame;
    },
  };
  const clock = {
    set: (fn: () => void, ms: number) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clear: (id: number) => { timers.delete(id); },
    advance: (ms: number) => { now += ms; for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); } },
  };
  const events: string[] = [];
  const client = createRealmClient({
    win, doc, realmUrl: 'exec-studio://p/vendor/motion3d-realm.html', fps: 30, emit: (e: string) => events.push(e), frameTimeoutMs: 1500,
    fetchBytes: async () => new ArrayBuffer(4), timers: clock, makeToken: () => `tok${tokenSeq++}`,
  });
  const flush = () => new Promise<void>((r) => setImmediate(r));
  return { client, clock, live, frames, sent, events, dispatch, flush };
}

test('init, teardown and re-init leave exactly zero stray mounts and wait for the dispose ack', async () => {
  const r = rig();
  await r.client.ensureInit();
  assert.equal(r.live.size, 1);
  const down = r.client.teardown();
  await r.flush(); await down;
  assert.equal(r.live.size, 0);
  assert.ok(r.sent.some((m) => m.type === 'dispose'));
  await r.client.ensureInit();
  assert.equal(r.live.size, 1);
  await r.client.teardown();
  assert.equal(r.live.size, 0);
});

test('teardown without a dispose ack still removes the realm after the bounded wait', async () => {
  const r = rig({ ackDispose: false });
  await r.client.ensureInit();
  const down = r.client.teardown();
  await r.flush();
  assert.equal(r.live.size, 1, 'mount stays until the ack or the 200ms bound');
  r.clock.advance(DISPOSE_ACK_MS);
  await down;
  assert.equal(r.live.size, 0);
});

test('a boot timeout removes the failed realm and the next init starts clean without leaking a context', async () => {
  const r = rig({ boot: false });
  const first = r.client.ensureInit();
  const settled = first.then(() => 'ok', (e: Error) => e.message);
  r.clock.advance(BOOT_TIMEOUT_MS);
  assert.equal(await settled, 'realm_boot_timeout');
  assert.equal(r.live.size, 0);
  assert.ok(r.events.includes('frame_timeout'));
  const second = r.client.ensureInit();
  assert.equal(r.live.size, 1, 'only the new realm is mounted');
  r.client.teardown().catch(() => {});
  await second.catch(() => {});
  r.clock.advance(DISPOSE_ACK_MS);
  await r.flush();
  assert.equal(r.live.size, 0);
});

test('teardown during init rejects the waiter immediately and a stale failure cannot clobber a newer init', async () => {
  const r = rig({ boot: false });
  const stale = r.client.ensureInit().then(() => 'ok', (e: Error) => e.message);
  const down = r.client.teardown();
  assert.equal(await stale, 'disposed');
  r.clock.advance(DISPOSE_ACK_MS); await down;
  assert.equal(r.live.size, 0);
  const next = r.client.ensureInit().catch(() => {});
  assert.equal(r.live.size, 1);
  assert.equal(r.client.ensureInit(), r.client.ensureInit(), 'the newer init promise is retained');
  r.clock.advance(BOOT_TIMEOUT_MS); await next;
  assert.equal(r.live.size, 0);
});

test('messages without the per-instance token or from another window are ignored and frame.src stays fragment-free', async () => {
  const r = rig({ boot: false });
  const init = r.client.ensureInit().then(() => 'ok', (e: Error) => e.message);
  const frame = r.frames[0]!;
  assert.equal(frame.src, 'exec-studio://p/vendor/motion3d-realm.html');
  r.dispatch({}, { source: 'exec-motion3d-realm', type: 'boot' });
  await r.flush();
  assert.equal(r.sent.length, 0, 'a boot from another window never triggers init');
  frame.contentWindow.postMessage = (m: Msg) => { r.sent.push(m); };
  r.dispatch(frame.contentWindow, { source: 'exec-motion3d-realm', type: 'boot' });
  assert.equal(r.sent.length, 1);
  const tok = String(r.sent[0]!.token);
  r.dispatch(frame.contentWindow, { source: 'exec-motion3d-realm', token: 'wrong', type: 'init-ok', epoch: r.client.epoch });
  r.dispatch({}, { source: 'exec-motion3d-realm', token: tok, type: 'init-ok', epoch: r.client.epoch });
  await r.flush();
  assert.equal(r.client.ready, false, 'forged init-ok is ignored');
  r.dispatch(frame.contentWindow, { source: 'exec-motion3d-realm', token: tok, type: 'init-ok', epoch: r.client.epoch });
  assert.equal(await init, 'ok');
});

test('a render that finds the realm without its clip is refilled once with only the assets it needs', async () => {
  const r = rig();
  await r.client.ensureInit();
  const frame = r.frames[0]!, token = String(r.sent.find((m) => m.type === 'init')!.token);
  const clip = { compId: 'c1', revision: 2, startF: 0, durF: 30, assetUrls: { hero: 'exec-studio://p/media/ab/hero.glb' }, scene: {} };
  const reply = (d: Msg) => queueMicrotask(() => r.dispatch(frame.contentWindow, { source: 'exec-motion3d-realm', token, epoch: r.client.epoch, ...d }));
  let renders = 0, resident = false;
  frame.contentWindow.postMessage = (m: Msg) => {
    r.sent.push(m);
    if (m.type !== 'render') return;
    renders += 1;
    const req = (m.requests as Msg[])[0]!;
    if (req.clip) resident = true;
    if (!resident) reply({ type: 'frame-error', seq: m.seq, event: 'need_assets', resident: [] });
    else reply({ type: 'frame', seq: m.seq, frame: m.frame, bitmaps: [], resident: [['c1', 2]] });
  };
  await r.client.render(3, 0.1, [{ clip, width: 64, height: 36 }]);
  assert.equal(renders, 1, 'first attempt already carries the clip because the mirror is empty');
  const again = r.sent.filter((m) => m.type === 'render').pop() as Msg;
  assert.ok((again.requests as Msg[])[0]!.assets, 'assets ride with the build request');
  await r.client.render(4, 0.13, [{ clip, width: 64, height: 36 }]);
  const last = r.sent.filter((m) => m.type === 'render').pop() as Msg;
  assert.equal((last.requests as Msg[])[0]!.clip, undefined, 'a resident clip is not resent');
});
