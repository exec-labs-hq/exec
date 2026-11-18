// A session factory failure must leave no admitted entry or native work.
// Other projects use the real session factory and bundled Host JSON; only the
// chosen project factory call is faulted at its owning module boundary.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { CanvasView } from "../components/CanvasView.js";
import { StudioWorkspaceProvider } from "../components/StudioWorkspaceProvider.js";
import { useStudioWorkspace, type StudioWorkspaceOwner } from "../runtime/workspace-context.js";
import { createNativeHostFixture } from "./support/native-host-port.js";
import { prepareProjects, type RestoreProjects } from "./support/restore-projects.js";
import "./support/warm-session-replica.js";

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn() }));
const fault = vi.hoisted(() => ({ projectId: null as string | null, attempts: 0 }));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock("../components/CanvasSurfacePane.js", () => ({ CanvasSurfacePane: () => null }));
vi.mock("../runtime/useCanvasKitPreparation.js", () => ({
  useCanvasKitPreparation: () => ({ status: "ready", canvasKit: {} }),
}));
vi.mock("../runtime/project-session.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../runtime/project-session.js")>();
  return {
    ...actual,
    createProjectSession: (tab: CanvasWorkspaceTab, onChange: Parameters<typeof actual.createProjectSession>[1]) => {
      if (tab.projectId === fault.projectId) { fault.attempts++; throw new Error("factory failed"); }
      return actual.createProjectSession(tab, onChange);
    },
  };
});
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

let owner: StudioWorkspaceOwner;
let projects: RestoreProjects;
let root: Root;
let host: HTMLDivElement;
const claim = (tab: CanvasWorkspaceTab) => {
  const legacy = owner as unknown as { admit?: (value: CanvasWorkspaceTab) => unknown; session?: (value: CanvasWorkspaceTab) => unknown };
  return legacy.admit ? legacy.admit(tab) : legacy.session?.(tab);
};
function Capture() { owner = useStudioWorkspace(); return null; }
const view = (tab: CanvasWorkspaceTab) =>
  <CanvasView tab={tab} bottomInset={0} onActivate={vi.fn()} onClose={vi.fn()} isFocused={() => true} />;
const mount = (children: React.ReactNode) =>
  act(async () => root.render(
    <StudioWorkspaceProvider tabs={[]} accountKey="account" lifetimeKey="L1" onTabChange={vi.fn()}>
      <Capture />
      {children}
    </StudioWorkspaceProvider>,
  ));
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion, { timeout: 4000 }); });
const quiet = () => act(async () => { for (let turn = 0; turn < 15; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const listenerCount = () => [...events.values()].reduce((total, set) => total + set.size, 0);
async function setup(keys: readonly string[]) {
  const fx = await createNativeHostFixture();
  projects = await prepareProjects(fx, keys);
  native.open.mockImplementation((args) => projects.open(args));
  native.close.mockImplementation((args) => projects.close(args));
  native.push.mockImplementation((args) => projects.push(args));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  native.open.mockReset(); native.close.mockReset(); native.push.mockReset();
  vi.clearAllMocks();
  events.clear();
  fault.projectId = null;
  fault.attempts = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

// ---- genuine RED expected: admit has no factory catch ----

test("a throwing session factory is a scoped refusal: admit does not throw and leaves no entry", async () => {
  await setup(["a", "bad"]);
  const bad = projects.tab("bad", "thread-a");
  fault.projectId = bad.projectId;
  await mount(null);
  await until(() => expect(owner).toBeDefined());
  await quiet();
  const before = listenerCount();
  let result: unknown;
  expect(() => { result = claim(bad); }).not.toThrow();           // candidate: "factory failed" escapes admit
  expect(typeof result).toBe("string");                           // refusal copy, never a half-built session
  expect(owner.refusal(bad.projectId)).toBeNull();                // no retained entry for the failed project
  expect(native.open.mock.calls.some((call) => call[0].slug === projects.slug("bad"))).toBe(false);
  expect(native.close).not.toHaveBeenCalled();
  expect(listenerCount()).toBe(before);                           // nothing subscribed for a session that never existed
});

test("a throwing session factory does not strand the pane in loading and does not block other canvases", async () => {
  await setup(["a", "bad"]);
  const bad = projects.tab("bad", "thread-a");
  const good = projects.tab("a", "thread-a");
  fault.projectId = bad.projectId;
  await mount(<>{view(bad)}{view(good)}</>);
  await until(() => expect(native.open.mock.calls.some((call) => call[0].slug === projects.slug("a"))).toBe(true));
  await quiet();
  // the failed pane shows the existing failed state with Try again; the healthy pane still opened
  const buttons = [...host.querySelectorAll("button")].map((button) => button.textContent);
  expect(buttons).toContain("Try again");                         // candidate: bad pane is "Opening" forever (error swallowed)
  expect(native.open.mock.calls.some((call) => call[0].slug === projects.slug("bad"))).toBe(false);
});

// ---- controls ----

test("control: after the fault clears a retry admits the project once", async () => {
  await setup(["bad"]);
  const bad = projects.tab("bad", "thread-a");
  fault.projectId = bad.projectId;
  await mount(view(bad));
  await quiet();
  fault.projectId = null;
  await act(async () => { [...host.querySelectorAll("button")].find((button) => button.textContent === "Try again")?.click(); });
  await until(() => expect(native.open).toHaveBeenCalledOnce());
});

test("control: a healthy admit returns the session and creates exactly one entry", async () => {
  await setup(["a"]);
  const tab = projects.tab("a", "thread-a");
  await mount(null);
  await until(() => expect(owner).toBeDefined());
  const first = claim(tab);
  expect(typeof first).not.toBe("string");
  expect(claim(tab)).toBe(first);
  expect(fault.attempts).toBe(0);
});
