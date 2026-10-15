// Fault only the platform Host-state listener registration. Project open, push
// and close still use the real session and bundled Host JSON. A failed listener
// can be retried explicitly, and late or retired listeners unsubscribe exactly.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createProjectSession } from "../runtime/project-session.js";
import { createNativeHostFixture } from "./support/native-host-port.js";
import { prepareProjects, type RestoreProjects } from "./support/restore-projects.js";

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn() }));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
const fault = vi.hoisted(() => ({ rejectHost: 0, hostGate: null as Promise<void> | null }));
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
    if (name === "studio://host") {
      if (fault.rejectHost > 0) { fault.rejectHost--; throw new Error("host listener unavailable"); }
      if (fault.hostGate) await fault.hostGate;
    }
    const set = events.get(name) ?? new Set();
    set.add(callback);
    events.set(name, set);
    return () => { set.delete(callback); };
  },
}));

let projects: RestoreProjects;
const sessions: ReturnType<typeof createProjectSession>[] = [];
const turns = async (count = 15) => { for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const hostListeners = () => events.get("studio://host")?.size ?? 0;
const emit = async (payload: unknown) => { for (const callback of [...(events.get("studio://host") ?? [])]) callback(payload); await turns(); };
const until = async (assertion: () => void, timeoutMs = 4000) => {
  const limit = Date.now() + timeoutMs;
  for (;;) {
    try { assertion(); return; }
    catch (error) { if (Date.now() > limit) throw error; await new Promise((resolve) => setTimeout(resolve, 10)); }
  }
};
const create = () => {
  const session = createProjectSession(projects.tab("a", "thread-a"), vi.fn());
  sessions.push(session);
  return session;
};

beforeEach(async () => {
  native.open.mockReset(); native.close.mockReset(); native.push.mockReset();
  vi.clearAllMocks();
  events.clear();
  fault.rejectHost = 0;
  fault.hostGate = null;
  const fx = await createNativeHostFixture();
  projects = await prepareProjects(fx, ["a"]);
  native.open.mockImplementation((args) => projects.open(args));
  native.close.mockImplementation((args) => projects.close(args));
  native.push.mockImplementation((args) => projects.push(args));
});
afterEach(async () => { for (const session of sessions.splice(0)) session.retire(); await turns(5); });

// ---- genuine RED expected on the candidate ----

test("after a rejected host registration, manual Try again installs exactly one listener and opens", async () => {
  fault.rejectHost = 1;
  const session = create();
  await expect(session.start()).rejects.toBeDefined();
  expect(session.getSnapshot().state).toBe("failed");
  expect(hostListeners()).toBe(0);
  await expect(session.getSnapshot().retry()).resolves.toBeUndefined();   // candidate: rejects again from the cached failed registration (assertion RED, not an unasserted throw)
  await until(() => expect(session.getSnapshot().state).toBe("ready"));
  expect(hostListeners()).toBe(1);
});

test("the reinstalled listener is live: restarting then ready recovers the session", async () => {
  fault.rejectHost = 1;
  const session = create();
  await expect(session.start()).rejects.toBeDefined();
  await expect(session.getSnapshot().retry()).resolves.toBeUndefined();   // assertion RED on the cached rejected registration
  await until(() => expect(session.getSnapshot().state).toBe("ready"));
  native.open.mockClear();
  await emit({ state: "restarting" });
  expect(session.getSnapshot().state).toBe("reconnecting");
  await emit({ state: "ready" });
  await until(() => expect(session.getSnapshot().state).toBe("ready"));
  expect(native.open).toHaveBeenCalledOnce();
});

// ---- controls ----

test("control: a healthy start binds exactly one listener and a later Try again keeps that same one", async () => {
  const session = create();
  await session.start();
  expect(hostListeners()).toBe(1);
  await session.getSnapshot().retry();
  await until(() => expect(session.getSnapshot().state).toBe("ready"));
  expect(hostListeners()).toBe(1);
});

test("control: a registration that resolves AFTER retire unsubscribes itself", async () => {
  let release!: () => void;
  fault.hostGate = new Promise<void>((resolve) => { release = resolve; });
  const session = create();
  void session.start().catch(() => undefined);
  await turns();
  session.retire();
  release();
  await turns();
  expect(hostListeners()).toBe(0);
});

test("control: cleanup pause leaves no host listener and a later ready opens nothing", async () => {
  const session = create();
  await session.start();
  native.open.mockClear();
  session.pauseForCleanup();
  expect(hostListeners()).toBe(0);
  await emit({ state: "ready" });
  expect(native.open).not.toHaveBeenCalled();
});
