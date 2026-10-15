// Two real Host projects expose a saved-tab identity mismatch: the tab keeps
// project A's id while its slug opens project B. The real session must refuse B
// before applying its bytes and retain its exact client until cleanup succeeds.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createProjectSession } from "../runtime/project-session.js";
import { createNativeHostFixture } from "./support/native-host-port.js";
import { prepareProjects, type RestoreProjects } from "./support/restore-projects.js";

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn() }));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock("../../../platform/tauri/studio/projects.js", () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close, studioProjectEdit: vi.fn(),
  studioProjectCreate: vi.fn(), studioProjectList: vi.fn(), studioProjectResolveConflict: vi.fn(),
}));
vi.mock("../../../platform/tauri/studio/sync.js", () => ({
  studioSyncPush: native.push, studioUndo: vi.fn(), studioRedo: vi.fn(),
  studioViewportReport: vi.fn(), studioSelectionReport: vi.fn(),
}));
vi.mock("../../../platform/tauri/events.js", () => ({
  on: async (name: string, callback: (payload: unknown) => void) => {
    const set = events.get(name) ?? new Set();
    set.add(callback);
    events.set(name, set);
    return () => { set.delete(callback); };
  },
}));

let projects: RestoreProjects;
const sessions: ReturnType<typeof createProjectSession>[] = [];
const turns = async (count = 15) => { for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); };
/** The saved tab says project a, but its slug now resolves to project b. */
const wrongTab = () => ({ ...projects.tab("a", "thread-a"), slug: projects.slug("b") });
const create = (tab = wrongTab()) => {
  const session = createProjectSession(tab, vi.fn());
  sessions.push(session);
  return session;
};

beforeEach(async () => {
  native.open.mockReset(); native.close.mockReset(); native.push.mockReset();
  vi.clearAllMocks();
  events.clear();
  const fx = await createNativeHostFixture();
  projects = await prepareProjects(fx, ["a", "b"]);
  native.open.mockImplementation((args) => projects.open(args));
  native.close.mockImplementation((args) => projects.close(args));
  native.push.mockImplementation((args) => projects.push(args));
});
afterEach(async () => { for (const session of sessions.splice(0)) session.retire(); await turns(5); });

// ---- genuine RED expected on the unchanged source ----

test("a returned project id that differs from the tab is refused before any document, replica or history is applied", async () => {
  const session = create();
  await session.start().catch(() => undefined);                    // baseline: resolves and shows project b as ready
  const view = session.getSnapshot();
  expect(view.state).toBe("missing");                              // the tab's canvas is gone: opening again cannot succeed
  expect(view.project).toBeNull();
  expect(view.editor).toBeNull();
  expect(view.canEdit).toBe(false);
  expect(native.push).not.toHaveBeenCalled();                      // nothing is ever pushed under either id
});

test("only the exact returned project is closed under this client; the saved tab id is never closed or pushed", async () => {
  const session = create();
  await session.start().catch(() => undefined);
  await turns();
  const clientId = session.getSnapshot().clientId;
  const closed = native.close.mock.calls.map((call) => call[0]);
  expect(closed).toEqual([{ project_id: projects.id("b"), client_id: clientId }]);   // baseline: none at start; later close would target id a
  expect(closed.some((args) => args.project_id === projects.id("a"))).toBe(false);
});

// Retained-client cleanup

test("if closing the mismatched open fails, session.close resolves by releasing the exact returned project once and never the stale tab id", async () => {
  native.close.mockImplementationOnce(async () => { throw new Error("host close failed"); });
  const session = create();
  await session.start().catch(() => undefined);
  const clientId = session.getSnapshot().clientId;
  expect(native.close).toHaveBeenCalledOnce();                     // one automatic attempt only, no retry loop
  const opensBefore = native.open.mock.calls.length;
  await expect(session.close()).resolves.toBeUndefined();          // no wrong-slug recovery, no unasserted throw
  expect(native.open.mock.calls.length).toBe(opensBefore);         // needsRecovery is bypassed for a confirmed mismatch-only session
  const closed = native.close.mock.calls.map((call) => call[0]);
  expect(closed).toEqual([
    { project_id: projects.id("b"), client_id: clientId },         // the failed automatic attempt
    { project_id: projects.id("b"), client_id: clientId },         // the manual release, exactly once
  ]);
});

test("while the exact foreign close keeps failing, a retry refuses without opening anything", async () => {
  native.close.mockImplementation(async () => { throw new Error("host close failed"); });
  const session = create();
  await session.start().catch(() => undefined);
  expect(native.open).toHaveBeenCalledOnce();
  await expect(session.getSnapshot().retry()).rejects.toBeDefined();   // beforeOpen refuses: the foreign client is still owned
  expect(native.open).toHaveBeenCalledOnce();                          // no second project.open
  expect(session.getSnapshot().state).toBe("missing");
  expect(native.close.mock.calls.every((call) => call[0].project_id === projects.id("b"))).toBe(true);
});

// A finite gate on the real foreign close lets retirement happen before cleanup
// completes; the session must repeat its lifetime check before a native open.

test("a session retired while the pending foreign close is in flight never starts its native open", async () => {
  const late = { release: () => {}, promise: Promise.resolve() };
  late.promise = new Promise<void>((resolve) => { late.release = resolve; });
  try {
    native.close.mockImplementationOnce(async () => { throw new Error("host close failed"); });   // the automatic cleanup of the mismatched open fails
    const session = create();
    await session.start().catch(() => undefined);
    expect(native.open).toHaveBeenCalledOnce();
    expect(session.getSnapshot().state).toBe("missing");
    // The explicit retry first closes the pending foreign client; that REAL delegated close is delayed and then succeeds.
    native.close.mockImplementationOnce(async (args) => { await late.promise; return projects.close(args); });
    const retry = session.getSnapshot().retry();
    await turns();
    expect(native.close).toHaveBeenCalledTimes(2);                   // the delayed cleanup is in flight
    session.retire();                                                // the session is retired BEFORE that close resolves
    late.release();
    await retry.catch(() => undefined);
    await turns();
    expect(native.open).toHaveBeenCalledOnce();                      // candidate: 2, a retired session opened a client nobody owns
  } finally { late.release(); }
});

// ---- controls ----

test("control: a tab whose slug and id agree opens ready and never closes during start", async () => {
  const session = create(projects.tab("a", "thread-a"));
  await session.start();
  expect(session.getSnapshot().state).toBe("ready");
  expect(native.close).not.toHaveBeenCalled();
});

test("control: a generic failed open still recovers and closes the saved project id as before", async () => {
  native.open.mockImplementationOnce(async () => { throw new Error("transport failed"); });
  const session = create(projects.tab("a", "thread-a"));
  await session.start().catch(() => undefined);
  expect(session.getSnapshot().state).toBe("failed");
  await session.close();                                           // existing semantics: recover, then close the saved id
  expect(native.close.mock.calls.map((call) => call[0].project_id)).toEqual([projects.id("a")]);
});

test("control: a prior verified replica keeps the existing recovery and close rules after a refused reopen", async () => {
  const session = create(projects.tab("a", "thread-a"));
  await session.start();
  const replica = session.getSnapshot().editor;
  expect(replica).not.toBeNull();
  // The next open is redirected to project b at the platform boundary only; the Host's reply for b is real.
  native.open.mockImplementationOnce((args) => projects.open({ ...args, slug: projects.slug("b") }));
  await session.getSnapshot().retry().catch(() => undefined);
  expect(session.getSnapshot().state).toBe("failed");
  expect(session.getSnapshot().editor).toBe(replica);            // the verified replica and its admitted bytes are retained
  await session.close();                                           // recovery runs (not bypassed), then the saved id is closed
  expect(native.close.mock.calls.map((call) => call[0].project_id)).toEqual([projects.id("b"), projects.id("a")]);
});

test("control: the other project is untouched; a normal client can still open it afterwards", async () => {
  const bad = create();
  await bad.start().catch(() => undefined);
  const good = create(projects.tab("b", "thread-a"));
  await good.start();
  expect(good.getSnapshot().state).toBe("ready");
  expect(good.getSnapshot().project).not.toBeNull();
});
