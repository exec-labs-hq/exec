import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createProjectSession } from '../runtime/project-session.js';
import { createNativeHostFixture } from './support/native-host-port.js';
import { prepareProjects, type RestoreProjects } from './support/restore-projects.js';

const driver = vi.hoisted(() => ({
  now: 10, decodeAt: 70, replicaAt: 110, drainAt: 160,
  open: vi.fn(), close: vi.fn(), push: vi.fn(),
  events: new Map<string, Set<(payload: unknown) => void>>(),
}));
vi.hoisted(() => { vi.stubGlobal('__EXEC_CANVAS_PERFORMANCE_QA__', true); });
vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectOpen: driver.open, studioProjectClose: driver.close,
  studioProjectEdit: vi.fn(), studioProjectResolveConflict: vi.fn(),
}));
vi.mock('../../../platform/tauri/studio/sync.js', () => ({
  studioSyncPush: driver.push, studioUndo: vi.fn(), studioRedo: vi.fn(),
}));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: async (name: string, callback: (payload: unknown) => void) => {
    driver.now = 20;
    const listeners = driver.events.get(name) ?? new Set();
    listeners.add(callback);
    driver.events.set(name, listeners);
    return () => { listeners.delete(callback); };
  },
}));
vi.mock('../runtime/project-bytes.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../runtime/project-bytes.js')>();
  return { ...actual, decode: (...args: Parameters<typeof actual.decode>) => {
    const bytes = actual.decode(...args);
    driver.now = driver.decodeAt;
    return bytes;
  } };
});
vi.mock('../runtime/session-replica.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../runtime/session-replica.js')>();
  return { ...actual, createSessionReplica: (...args: Parameters<typeof actual.createSessionReplica>) => {
    const replica = actual.createSessionReplica(...args);
    driver.now = driver.replicaAt;
    return replica;
  } };
});
vi.mock('../runtime/project-queue.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../runtime/project-queue.js')>();
  return { ...actual, createProjectQueue: (...args: Parameters<typeof actual.createProjectQueue>) => {
    const queue = actual.createProjectQueue(...args);
    const drain = queue.drain;
    queue.drain = async () => { await drain(); driver.now = driver.drainAt; };
    return queue;
  } };
});

type Session = ReturnType<typeof createProjectSession>;
type Stages = { setupMs: number; nativeOpenMs: number; snapshotApplyMs: number; replicaCreateMs: number; finalizeMs: number };
const stages = (session: Session): Stages | null =>
  (session as Session & { getOpeningStages?: () => Stages | null }).getOpeningStages?.() ?? null;
const expected: Stages = { setupMs: 10, nativeOpenMs: 20, snapshotApplyMs: 30, replicaCreateMs: 40, finalizeMs: 50 };
let projects: RestoreProjects;
const sessions: Session[] = [];
const create = (wrong = false) => {
  const session = createProjectSession({ ...projects.tab('a', 'thread-test'),
    ...(wrong ? { slug: projects.slug('b') } : {}) }, vi.fn());
  sessions.push(session);
  return session;
};
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

beforeEach(async () => {
  driver.now = 10; driver.decodeAt = 70; driver.replicaAt = 110; driver.drainAt = 160;
  driver.events.clear(); driver.open.mockReset(); driver.close.mockReset(); driver.push.mockReset();
  vi.spyOn(performance, 'now').mockImplementation(() => driver.now);
  const fixture = await createNativeHostFixture();
  projects = await prepareProjects(fixture, ['a', 'b']);
  driver.open.mockImplementation(async args => {
    const result = await projects.open(args);
    driver.now = 40;
    return result;
  });
  driver.close.mockImplementation(args => projects.close(args));
  driver.push.mockImplementation(args => projects.push(args));
});
afterEach(() => {
  for (const session of sessions.splice(0)) session.retire();
  vi.restoreAllMocks();
});

test('the actual authoritative open records five consecutive completed stages without changing readiness', async () => {
  const session = create();
  expect(stages(session)).toBeNull();
  const published: Array<Stages | null> = [];
  const off = session.subscribe(() => {
    if (session.getSnapshot().state === 'ready') published.push(stages(session));
  });
  await session.start();
  off();
  expect(session.getSnapshot().state).toBe('ready');
  expect(session.getSnapshot().project?.pages.toArray()).not.toHaveLength(0);
  expect(stages(session)).toEqual(expected);
  expect(published).toEqual([expected]);
  expect(driver.open).toHaveBeenCalledOnce();
  expect(driver.push).not.toHaveBeenCalled();
});

test('completed stage values are copied and a new open clears the old observation', async () => {
  const session = create();
  await session.start();
  const first = stages(session);
  expect(first).toEqual(expected);
  first!.setupMs = 999;
  expect(stages(session)).toEqual(expected);
  const gate = deferred();
  driver.open.mockImplementationOnce(async args => {
    await gate.promise;
    const result = await projects.open(args);
    driver.now = 40;
    return result;
  });
  driver.now = 10;
  const retry = session.getSnapshot().retry();
  expect(stages(session)).toBeNull();
  gate.release();
  await retry;
  expect(stages(session)).toEqual({ ...expected, replicaCreateMs: 0, finalizeMs: 90 });
});

test.each(['retire', 'pauseForCleanup'] as const)('%s clears completed stages and fences a held real open', async kind => {
  const session = create();
  await session.start();
  expect(stages(session)).toEqual(expected);
  const gate = deferred();
  const entered = deferred();
  driver.open.mockImplementationOnce(async args => {
    entered.release();
    await gate.promise;
    const result = await projects.open(args);
    driver.now = 40;
    return result;
  });
  driver.now = 10;
  const retry = session.getSnapshot().retry();
  await entered.promise;
  session[kind]();
  expect(stages(session)).toBeNull();
  gate.release();
  await retry;
  expect(stages(session)).toBeNull();
  expect(session.getSnapshot().state).toBe('failed');
});

test.each(['foreign', 'failure'] as const)('%s open never publishes partial stage durations', async kind => {
  const session = create(kind === 'foreign');
  if (kind === 'failure') driver.open.mockRejectedValueOnce(new Error('fixture failure'));
  await expect(session.start()).rejects.toBeDefined();
  // A foreign open means the tab's canvas is gone; any other failure may be retried.
  expect(session.getSnapshot().state).toBe(kind === 'foreign' ? 'missing' : 'failed');
  expect(stages(session)).toBeNull();
});

test.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 30])('invalid or backward snapshot clock %s leaves the real session ready without a report', async clock => {
  driver.decodeAt = clock;
  const session = create();
  await session.start();
  expect(session.getSnapshot().state).toBe('ready');
  expect(stages(session)).toBeNull();
});


test.each([
  ['studio_project_missing', 'missing'],
  ['engine_unavailable', 'failed'],
] as const)('native open failure %s preserves whether another try can help', async (code, state) => {
  const session = create();
  driver.open.mockRejectedValueOnce({ code, message: 'Open failed.', retryable: code !== 'studio_project_missing' });
  await expect(session.start()).rejects.toMatchObject({ code });
  expect(session.getSnapshot().state).toBe(state);
  expect(stages(session)).toBeNull();
});

test('a view-only canvas opens and reads but never admits a person edit', async () => {
  const session = createProjectSession({ ...projects.tab('a', 'thread-test'), readOnly: true }, vi.fn());
  sessions.push(session);
  await session.start();
  expect(session.getSnapshot().state).toBe('ready');
  expect(session.getCanEdit()).toBe(false);
  expect(session.getSnapshot().canEdit).toBe(false);
  expect(await session.edit({} as never)).toBe(false);
  expect(driver.push).not.toHaveBeenCalled();
});

test('the ordinary canvas still edits', async () => {
  const session = create();
  await session.start();
  expect(session.getCanEdit()).toBe(true);
});
