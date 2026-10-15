import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: native.emit }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.resetModules();
  native.invoke.mockReset();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});
const desktop = () => Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
const ready = (sessionId: string | null) => ({ op: 'session.ready', binding: { sessionId } });

test('create sends the canonical wire names and returns the validated start', async () => {
  desktop();
  native.invoke.mockResolvedValue({ ready: ready('s1'), runId: 'run-1' });
  const { createCanvasHarnessSession } = await import('../canvases.js');
  const out = await createCanvasHarnessSession('t1', 'cp_1', 'codex', 'm');
  expect(out.runId).toBe('run-1');
  expect(native.invoke).toHaveBeenCalledWith('canvas_harness_session_create',
    { thread_id: 't1', project_id: 'cp_1', harness_id: 'codex', model_id: 'm' });
});

test('create defaults a missing model to null', async () => {
  desktop();
  native.invoke.mockResolvedValue({ ready: ready('s1'), runId: 'run-1' });
  const { createCanvasHarnessSession } = await import('../canvases.js');
  await createCanvasHarnessSession('t1', 'cp_1', 'codex');
  expect(native.invoke.mock.calls[0]?.[1]).toMatchObject({ model_id: null });
});

test.each([
  ['blank run id', { ready: ready('s1'), runId: ' ' }, 's1'],
  ['missing run id', { ready: ready('s1') }, 's1'],
  ['oversized run id', { ready: ready('s1'), runId: 'r'.repeat(513) }, 's1'],
  ['wrong op', { ready: { op: 'other', binding: { sessionId: 's2' } }, runId: 'r' }, 's2'],
  ['no session id', { ready: ready(null), runId: 'r' }, null],
  ['not an object', 'nope', null],
])('a malformed create reply (%s) throws a shape error that keeps only a valid owner', async (_n, reply, id) => {
  desktop();
  native.invoke.mockResolvedValue(reply);
  const { createCanvasHarnessSession, CanvasSessionShapeError } = await import('../canvases.js');
  const failure = await createCanvasHarnessSession('t1', 'cp_1', 'codex').catch((e: unknown) => e);
  expect(failure).toBeInstanceOf(CanvasSessionShapeError);
  expect((failure as { sessionId: string | null }).sessionId).toBe(id);
  expect((failure as Error).message).toBe('Canvas agent could not start. Try again.');
});

test('send, respond and close use the project scoped wire names', async () => {
  desktop();
  native.invoke.mockResolvedValue({ op: 'acknowledged', sessionId: 's1' });
  const api = await import('../canvases.js');
  await api.sendCanvasHarnessText('t1', 'cp_1', 's1', 'hi', 'high');
  await api.sendCanvasHarnessText('t1', 'cp_1', 's1', 'hi');
  await api.respondCanvasHarnessRequest('t1', 'cp_1', 's1', 'req', { ok: true });
  await api.closeCanvasHarnessSession('t1', 'cp_1', 's1');
  expect(native.invoke.mock.calls).toEqual([
    ['canvas_harness_session_send', { thread_id: 't1', project_id: 'cp_1', session_id: 's1', text: 'hi', effort: 'high' }],
    ['canvas_harness_session_send', { thread_id: 't1', project_id: 'cp_1', session_id: 's1', text: 'hi', effort: null }],
    ['canvas_harness_session_respond', { thread_id: 't1', project_id: 'cp_1', session_id: 's1', native_request_id: 'req', response: { ok: true } }],
    ['canvas_harness_session_close', { thread_id: 't1', project_id: 'cp_1', session_id: 's1' }],
  ]);
});

test('browser preview refuses create, send and respond and acknowledges close locally', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const api = await import('../canvases.js');
  await expect(api.createCanvasHarnessSession('t', 'p', 'h')).rejects.toThrow('browser preview');
  await expect(api.sendCanvasHarnessText('t', 'p', 's', 'x')).rejects.toThrow('browser preview');
  await expect(api.respondCanvasHarnessRequest('t', 'p', 's', 'r', {})).rejects.toThrow('browser preview');
  await expect(api.closeCanvasHarnessSession('t', 'p', 's')).resolves.toEqual({ op: 'acknowledged', sessionId: 's' });
  expect(native.invoke).not.toHaveBeenCalled();
});
