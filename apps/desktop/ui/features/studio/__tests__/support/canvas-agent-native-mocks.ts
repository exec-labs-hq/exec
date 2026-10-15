import { vi } from 'vitest';

/**
 * Native boundaries of the Canvas agent. This module imports only vitest on purpose: the
 * `vi.mock` factories read it while the code under test is still being imported.
 */
export class MockShapeError extends Error {
  constructor(readonly sessionId: string | null) {
    super('Canvas agent could not start. Try again.');
    this.name = 'CanvasSessionShapeError';
  }
}

export const native = {
  create: vi.fn(), send: vi.fn(), respond: vi.fn(), close: vi.fn(),
  end: vi.fn(), undo: vi.fn(), on: vi.fn(), listen: vi.fn(),
};

export const canvasesModule = () => ({
  CanvasSessionShapeError: MockShapeError,
  createCanvasHarnessSession: native.create, sendCanvasHarnessText: native.send,
  respondCanvasHarnessRequest: native.respond, closeCanvasHarnessSession: native.close,
});
export const runsModule = () => ({ studioRunEnd: native.end, studioRunUndo: native.undo });
export const eventsModule = () => ({ on: native.on });
export const harnessEventsModule = () => ({ onHarnessEvent: native.listen });

interface Entry { name: string; handler: (payload: unknown) => void; live: boolean }
export const bus = {
  entries: [] as Entry[],
  unsubscribed: [] as string[],
  harness: null as null | ((envelope: unknown) => void),
};

export const SESSION = 'session-1';
export const RUN = 'run-1';
export const READY = { op: 'session.ready', binding: { sessionId: SESSION } };
export const SUMMARY = { summary: { created: 1, updated: 0, deleted: 0, images: [] as string[] } };

/** Reset every mock to a healthy default; individual tests then override one boundary. */
export function arm(): void {
  vi.resetAllMocks();
  bus.entries.length = 0;
  bus.unsubscribed.length = 0;
  bus.harness = null;
  native.on.mockImplementation(async (name: string, handler: (payload: unknown) => void) => {
    const entry: Entry = { name, handler, live: true };
    bus.entries.push(entry);
    return () => { entry.live = false; bus.unsubscribed.push(name); };
  });
  native.listen.mockImplementation(async (callback: (envelope: unknown) => void) => {
    bus.harness = callback;
    return vi.fn();
  });
  native.create.mockResolvedValue({ ready: READY, runId: RUN });
  native.send.mockResolvedValue({ op: 'acknowledged' });
  native.respond.mockResolvedValue({ op: 'acknowledged' });
  native.close.mockResolvedValue({ op: 'acknowledged', sessionId: SESSION });
  native.end.mockResolvedValue(SUMMARY);
  native.undo.mockResolvedValue({ undone: 1 });
}

export const emitStudio = (name: string, payload: unknown): void => {
  for (const entry of [...bus.entries]) if (entry.live && entry.name === name) entry.handler(payload);
};
export const emitHarness = (event: unknown, sessionId = SESSION): void => bus.harness?.({ sessionId, event });
export const listening = (name: string): number => bus.entries.filter((e) => e.live && e.name === name).length;
export const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

/** Run-scoped `on` registrations in call order; the mount-time `studio://retired` listener is not a run listener. */
export const runListens = (): Array<{ name: string; at: number }> => native.on.mock.calls
  .map(([name], index) => ({ name: name as string, at: native.on.mock.invocationCallOrder[index] ?? Number.NaN }))
  .filter((call) => call.name !== 'studio://retired');
