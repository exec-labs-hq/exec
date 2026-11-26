// Restore projects through the real provider, session, queue, replica and editor.
// Typed platform commands delegate to the bundled Host JSON; only the platform
// event bus is mocked. Same-commit restoration and lifetime changes must reopen.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { StudioWorkspaceProvider } from "../components/StudioWorkspaceProvider.js";
import type { StudioProjectView } from "../model/project-view.js";
import { useStudioProject } from "../runtime/useStudioProject.js";
import type { StudioSession } from "../runtime/project-session.js";
import { useStudioWorkspace, type StudioWorkspaceOwner } from "../runtime/workspace-context.js";
import { createNativeHostFixture } from "./support/native-host-port.js";
import { prepareProjects, type RestoreProjects } from "./support/restore-projects.js";
import "./support/warm-session-replica.js";

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn() }));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock("../../../platform/tauri/studio/projects.js", () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close, studioProjectEdit: vi.fn(),
  studioProjectCreate: vi.fn(), studioProjectList: vi.fn(), studioProjectResolveConflict: vi.fn(),
}));
vi.mock("../../../platform/tauri/studio/sync.js", () => ({
  studioSyncPush: native.push, studioUndo: vi.fn(), studioRedo: vi.fn(),
  studioViewportReport: vi.fn(async () => ({})), studioSelectionReport: vi.fn(async () => ({})),
}));
vi.mock("../../../platform/tauri/studio/fonts.js", () => ({ studioFontsList: vi.fn(), studioFontBytes: vi.fn() }));
vi.mock("../../../platform/tauri/events.js", () => ({
  on: async (name: string, callback: (payload: unknown) => void) => {
    const set = events.get(name) ?? new Set();
    set.add(callback);
    events.set(name, set);
    return () => { set.delete(callback); };
  },
}));

const views = new Map<string, StudioProjectView>();
let owner: StudioWorkspaceOwner;
let projects: RestoreProjects;
let root: Root;
let host: HTMLDivElement;

function Pane({ tab }: { tab: CanvasWorkspaceTab }) {
  owner = useStudioWorkspace();
  views.set(tab.id, useStudioProject(tab));
  return null;
}
function App({ lifetime, tabs }: { lifetime: string; tabs: readonly CanvasWorkspaceTab[] }) {
  return (
    <StudioWorkspaceProvider tabs={tabs} accountKey="account" lifetimeKey={lifetime} onTabChange={vi.fn()}>
      {tabs.map((tab) => <Pane key={tab.id} tab={tab} />)}
    </StudioWorkspaceProvider>
  );
}
const render = (lifetime: string, tabs: readonly CanvasWorkspaceTab[]) =>
  act(async () => root.render(<App lifetime={lifetime} tabs={tabs} />));
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion, { timeout: 4000 }); });
const emit = (name: string, payload: unknown) =>
  act(async () => { for (const callback of [...(events.get(name) ?? [])]) callback(payload); });
const closedProjects = () => native.close.mock.calls.map((call) => call[0].project_id as string);
const openedSlugs = () => native.open.mock.calls.map((call) => call[0].slug as string);
const view = (key: string) => {
  const found = views.get(`tab-${key}`);
  if (!found) throw new Error(`No pane view for ${key}`);
  return found;
};
/** One real Host child per test; the fixture's own afterEach owner disposes it. */
async function setup(keys: readonly string[]) {
  const fx = await createNativeHostFixture();
  projects = await prepareProjects(fx, keys);
  native.open.mockImplementation((args) => projects.open(args));
  native.close.mockImplementation((args) => projects.close(args));
  native.push.mockImplementation((args) => projects.push(args));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  events.clear();
  views.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

// ---- genuine RED expected on the unchanged source ----

test("a restored tab first rendered in the same commit as a thread change opens, stays editable and is never closed", async () => {
  await setup(["a", "b"]);
  await render("L1", [projects.tab("a", "thread-a")]);
  await until(() => expect(view("a").state).toBe("ready"));
  native.open.mockClear();
  native.close.mockClear();
  await render("L2", [projects.tab("b", "thread-b")]);          // restored tab B and the new lifetime key arrive in ONE commit
  await until(() => expect(closedProjects()).toContain(projects.id("a")));
  await until(() => expect(view("b").state).toBe("ready"));
  expect(view("b").canEdit).toBe(true);
  expect(view("b").editor).not.toBeNull();
  expect(closedProjects()).toEqual([projects.id("a")]);          // only the previous thread's canvas, exactly once
  expect(openedSlugs()).toEqual([projects.slug("b")]);           // B opened exactly once
});

test("two restored tabs of the new thread both survive the thread change", async () => {
  await setup(["a", "b", "c"]);
  await render("L1", [projects.tab("a", "thread-a")]);
  await until(() => expect(view("a").state).toBe("ready"));
  native.close.mockClear();
  await render("L2", [projects.tab("b", "thread-b"), projects.tab("c", "thread-b")]);
  await until(() => expect(closedProjects()).toContain(projects.id("a")));
  await until(() => expect(view("b").state).toBe("ready"));
  await until(() => expect(view("c").state).toBe("ready"));
  expect(closedProjects()).toEqual([projects.id("a")]);
  expect([view("b").canEdit, view("c").canEdit]).toEqual([true, true]);
});

test("returning to a workspace waits for its exact closing client and reopens the saved edits", async () => {
  await setup(["a"]);
  const tab = projects.tab("a", "thread-a");
  await render("L1", [tab]);
  await until(() => expect(view("a").state).toBe("ready"));
  const original = view("a");
  const pageId = original.project!.pages.get(0)!;
  await act(async () => {
    original.editor!.updateNodeWithUndo(pageId, { name: "Edited before leaving" }, "Edit before leaving");
  });
  const close = Promise.withResolvers<void>();
  native.close.mockImplementationOnce(async (args) => {
    await close.promise;
    return projects.close(args);
  });
  try {
    await render("L2", []);
    await until(() => expect(native.close).toHaveBeenCalledExactlyOnceWith({
      project_id: tab.projectId, client_id: original.clientId,
    }));
    await render("L1", [tab]);
    expect(view("a").state).toBe("loading");
    expect(openedSlugs()).toEqual([tab.slug]);
  } finally {
    await act(async () => close.resolve());
  }
  await until(() => expect(owner.refusal(tab.projectId)).toBeNull());
  await until(() => {
    expect(view("a").state).toBe("ready");
    expect(view("a").clientId).not.toBe(original.clientId);
    expect(view("a").editor!.graph.getNode(pageId)?.name).toBe("Edited before leaving");
  });
  expect(openedSlugs()).toEqual([tab.slug, tab.slug]);
});

test("a failed close can be retried from the restored pane without starting a second client early", async () => {
  await setup(["a"]);
  const tab = projects.tab("a", "thread-a");
  await render("L1", [tab]);
  await until(() => expect(view("a").state).toBe("ready"));
  const clientId = view("a").clientId;
  const close = Promise.withResolvers<void>();
  native.close.mockReturnValueOnce(close.promise);
  try {
    await render("L2", []);
    await until(() => expect(native.close).toHaveBeenCalledOnce());
    await render("L1", [tab]);
    expect(view("a").state).toBe("loading");
  } finally {
    await act(async () => close.reject(new Error("Close could not be confirmed")));
  }
  await until(() => expect(view("a").state).toBe("failed"));
  expect(native.close).toHaveBeenCalledOnce();
  expect(native.open).toHaveBeenCalledOnce();
  await act(async () => view("a").retry());
  await until(() => expect(view("a").state).toBe("ready"));
  expect(closedProjects()).toEqual([tab.projectId, tab.projectId]);
  expect(native.close).toHaveBeenLastCalledWith({ project_id: tab.projectId, client_id: clientId });
  expect(native.open).toHaveBeenCalledTimes(2);
});

test("leaving again before cleanup finishes never reopens the abandoned pane", async () => {
  await setup(["a"]);
  const tab = projects.tab("a", "thread-a");
  await render("L1", [tab]);
  await until(() => expect(view("a").state).toBe("ready"));
  const close = Promise.withResolvers<void>();
  native.close.mockImplementationOnce(async (args) => {
    await close.promise;
    return projects.close(args);
  });
  try {
    await render("L2", []);
    await until(() => expect(native.close).toHaveBeenCalledOnce());
    await render("L1", [tab]);
    expect(view("a").state).toBe("loading");
    await render("L2", []);
  } finally {
    await act(async () => close.resolve());
  }
  await until(() => expect(owner.refusal(tab.projectId)).toBeNull());
  expect(native.open).toHaveBeenCalledOnce();
});

test("after native retirement the SAME tab is admitted and opened again under the new lifetime key", async () => {
  await setup(["a"]);
  const tab = projects.tab("a", "thread-a");
  await render("L1", [tab]);
  await until(() => expect(view("a").state).toBe("ready"));
  await emit("studio://retired", {});
  expect(view("a").canEdit).toBe(false);
  native.open.mockClear();
  await render("L2", [tab]);                                      // same pane, new lifetime key
  await until(() => expect(view("a").state).toBe("ready"));       // baseline: stays "failed" (the child never re-renders after advance)
  expect(openedSlugs()).toEqual([projects.slug("a")]);
  expect(view("a").canEdit).toBe(true);
});

// ---- healthy controls (must pass before and after any repair) ----

test("control: initial mount of a restored tab opens once and is editable", async () => {
  await setup(["a"]);
  await render("L1", [projects.tab("a", "thread-a")]);
  await until(() => expect(view("a").state).toBe("ready"));
  expect(openedSlugs()).toEqual([projects.slug("a")]);
  expect(view("a").canEdit).toBe(true);
  expect(native.close).not.toHaveBeenCalled();
});

test("control: same-thread rerender with a new tabs array pauses and closes nothing", async () => {
  await setup(["a"]);
  await render("L1", [projects.tab("a", "thread-a")]);
  await until(() => expect(view("a").state).toBe("ready"));
  await render("L1", [projects.tab("a", "thread-a")]);
  expect(native.close).not.toHaveBeenCalled();
  expect(native.open).toHaveBeenCalledOnce();
  expect(view("a").canEdit).toBe(true);
});

test("control: a thread change to a thread with no canvases closes the old canvas exactly once", async () => {
  await setup(["a"]);
  await render("L1", [projects.tab("a", "thread-a")]);
  await until(() => expect(view("a").state).toBe("ready"));
  await render("L2", []);
  await until(() => expect(closedProjects()).toEqual([projects.id("a")]));
});

test("control: account teardown retires the captured owner and session without any native close", async () => {
  await setup(["a"]);
  const tab = projects.tab("a", "thread-a");
  await render("L1", [tab]);
  await until(() => expect(view("a").state).toBe("ready"));
  // Captured BEFORE unmount (React's views map is stale afterwards): `lookup` on the repaired owner, `session` on the unchanged baseline.
  const legacy = owner as unknown as {
    lookup?: (value: CanvasWorkspaceTab) => StudioSession | null;
    session?: (value: CanvasWorkspaceTab) => StudioSession;
  };
  const session = legacy.lookup ? legacy.lookup(tab) : legacy.session?.(tab);
  if (!session) throw new Error("FIXTURE ERROR (not RED): no captured session before unmount");
  await act(async () => root.unmount());
  expect(native.close).not.toHaveBeenCalled();
  expect(session.getSnapshot().canEdit).toBe(false);
  expect(session.getSnapshot().editor).toBeNull();
  root = createRoot(host);                                         // afterEach unmounts this fresh root
});

test("control: native retirement fences the replica without closing and leaves no editable owner", async () => {
  await setup(["a"]);
  await render("L1", [projects.tab("a", "thread-a")]);
  await until(() => expect(view("a").state).toBe("ready"));
  await emit("studio://retired", {});
  expect(native.close).not.toHaveBeenCalled();
  expect(view("a").canEdit).toBe(false);
  expect(view("a").editor).toBeNull();
});

test("control: twelve restored tabs in one lifetime all open and stay editable (twelve Host projects exactly)", async () => {
  const keys = Array.from({ length: 12 }, (_, i) => `k${i}`);
  await setup(keys);                                               // the first key reuses the fixture's initial project; others are created, not opened
  await render("L1", keys.map((key) => projects.tab(key, "thread-a")));
  await until(() => expect(keys.every((key) => view(key).state === "ready")).toBe(true));
  expect(native.open).toHaveBeenCalledTimes(12);
  expect(keys.every((key) => view(key).canEdit)).toBe(true);
  expect(native.close).not.toHaveBeenCalled();
});
