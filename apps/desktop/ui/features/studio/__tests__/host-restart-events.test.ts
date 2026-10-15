// Host-state events are delivered at the platform boundary without restarting
// the fixture child. The real session, replica and bundled Host JSON must retain
// admitted bytes and reopen only after the lost epoch finishes.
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
// Finite bounded poll (positive waits only); negative checks run after a positive event has been observed.
const until = async (assertion: () => void, timeoutMs = 4000) => {
  const limit = Date.now() + timeoutMs;
  for (;;) {
    try { assertion(); return; }
    catch (error) { if (Date.now() > limit) throw error; await new Promise((resolve) => setTimeout(resolve, 10)); }
  }
};
const turns = async (count = 15) => { for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const emit = async (name: string, payload: unknown) => {
  for (const callback of [...(events.get(name) ?? [])]) callback(payload);
  await turns();
};
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
/** Next recovery open waits on `gate`, then performs the REAL project.open (its result is fenced or applied by the session, never faked). */
const gates: ReturnType<typeof deferred>[] = [];
const gateNextOpen = (gate: ReturnType<typeof deferred>) => {
  gates.push(gate);                                           // released in afterEach so no late promise outlives its test
  native.open.mockImplementationOnce(async (args) => { await gate.promise; return projects.open(args); });
};
async function start() {
  const tab = projects.tab("a", "thread-a");
  const session = createProjectSession(tab, vi.fn());
  sessions.push(session);
  await session.start();
  expect(session.getSnapshot().state).toBe("ready");
  native.open.mockClear();                                    // the initial open is not part of recovery counts
  return session;
}

beforeEach(async () => {
  // mockReset (not only clearAllMocks): a queued mockImplementationOnce gate from a previous test must never reach the next test's initial open.
  native.open.mockReset();
  native.close.mockReset();
  native.push.mockReset();
  vi.clearAllMocks();
  events.clear();
  const fx = await createNativeHostFixture();
  projects = await prepareProjects(fx, ["a"]);
  native.open.mockImplementation((args) => projects.open(args));
  native.close.mockImplementation((args) => projects.close(args));
  native.push.mockImplementation((args) => projects.push(args));
});
afterEach(async () => {
  for (const gate of gates.splice(0)) gate.release();         // finite: unblock any held open before teardown
  await turns(5);
  for (const session of sessions.splice(0)) session.retire();
});

// ---- genuine RED expected on the unchanged source ----

test("restarting keeps the replica visible as reconnecting and not editable; ready recovers exactly once with the retained state vector", async () => {
  const session = await start();
  const replica = session.getSnapshot().editor;
  await emit("studio://host", { state: "restarting" });
  const paused = session.getSnapshot();
  expect(paused.state).toBe("reconnecting");
  expect(paused.canEdit).toBe(false);
  expect(paused.editor).toBe(replica);                        // the last canvas stays visible
  expect(native.open).not.toHaveBeenCalled();                 // nothing opens until the host is ready
  await emit("studio://host", { state: "ready" });
  await until(() => expect(session.getSnapshot().state).toBe("ready"));
  expect(native.open).toHaveBeenCalledOnce();
  expect(typeof native.open.mock.calls[0]?.[0].state_vector).toBe("string");   // healthy Doc: diff against its retained vector
  expect(session.getSnapshot().canEdit).toBe(true);
  expect(session.getSnapshot().editor).toBe(replica);         // same retained replica, not a rebuild
  await emit("studio://host", { state: "ready" });            // a late duplicate ready must not reopen a healthy session
  expect(native.open).toHaveBeenCalledOnce();
});

test("ready while the lost epoch's open is still in flight awaits that exact flight, then starts ONE fresh authoritative open (duplicates merged)", async () => {
  const session = await start();
  const gate = deferred();
  await emit("studio://host", { state: "restarting" });
  gateNextOpen(gate);
  await emit("studio://host", { state: "ready" });            // recovery open #1 starts and is held at the gate
  expect(native.open).toHaveBeenCalledOnce();
  await emit("studio://host", { state: "restarting" });       // the host restarts AGAIN: the in-flight open belongs to a lost epoch
  expect(session.getSnapshot().state).toBe("reconnecting");
  await emit("studio://host", { state: "ready" });
  await emit("studio://host", { state: "ready" });            // duplicate ready events are merged into one recovery task
  expect(native.open).toHaveBeenCalledOnce();                 // joining/starting while the old flight is pending is forbidden
  expect(session.getSnapshot().state).toBe("reconnecting");   // never "ready" from the fenced old result
  gate.release();
  await until(() => expect(native.open).toHaveBeenCalledTimes(2));   // exactly one FRESH authoritative open after the old flight settles
  await until(() => expect(session.getSnapshot().state).toBe("ready"));
  expect(native.open).toHaveBeenCalledTimes(2);
  expect(session.getSnapshot().canEdit).toBe(true);
});

test("cleanup or retirement while the old flight is pending fences the queued recovery: no fresh open, nothing applied", async () => {
  const session = await start();
  const gate = deferred();
  await emit("studio://host", { state: "restarting" });
  gateNextOpen(gate);
  await emit("studio://host", { state: "ready" });
  await emit("studio://host", { state: "restarting" });
  await emit("studio://host", { state: "ready" });            // queued behind the old flight
  session.retire();                                           // account teardown before the old flight settles
  gate.release();
  await turns(30);
  expect(native.open).toHaveBeenCalledOnce();                 // no fresh open was started for a retired session
  const snapshot = session.getSnapshot();
  expect(snapshot.editor).toBeNull();
  expect(snapshot.project).toBeNull();
  expect(snapshot.canEdit).toBe(false);
  expect(native.push).not.toHaveBeenCalled();
});

// ---- controls (pass before and after) ----

test("control: failed host exposes manual Try again, which recovers exactly once", async () => {
  const session = await start();
  await emit("studio://host", { state: "failed" });
  expect(session.getSnapshot().state).toBe("failed");
  expect(session.getSnapshot().canEdit).toBe(false);
  await session.getSnapshot().retry();
  expect(native.open).toHaveBeenCalledOnce();
  expect(session.getSnapshot().state).toBe("ready");
});

test("control: a healthy session ignores starting and ready events and never reopens", async () => {
  const session = await start();
  await emit("studio://host", { state: "starting" });
  await emit("studio://host", { state: "ready" });
  expect(native.open).not.toHaveBeenCalled();
  expect(session.getSnapshot().state).toBe("ready");
});

test("control: an open that completes after retirement is fenced and applies nothing", async () => {
  const session = await start();
  const gate = deferred();
  gateNextOpen(gate);
  const manual = session.getSnapshot().retry();               // manual recovery open held at the gate
  await until(() => expect(native.open).toHaveBeenCalledOnce());
  session.retire();
  gate.release();
  await manual.catch(() => undefined);
  await turns(10);
  expect(session.getSnapshot().editor).toBeNull();
  expect(session.getSnapshot().canEdit).toBe(false);
  expect(native.push).not.toHaveBeenCalled();
});
