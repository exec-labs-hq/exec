// Compose the actual Canvas commands, layout selector, provider and CanvasView
// over bundled Host JSON. Only the GPU surface is stubbed. Right-pane placement
// and provider admission must succeed together without creating another project.
import { StrictMode, act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceTabsState } from "../../../entities/workspace-tab/model/state.js";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { selectWorkspaceLayout, type WorkspaceSplit } from "../../workspace/tabs/model/selectWorkspaceLayout.js";
import { CanvasView } from "../components/CanvasView.js";
import { StudioWorkspaceProvider } from "../components/StudioWorkspaceProvider.js";
import { useCanvasTabCommands } from "../runtime/useCanvasTabCommands.js";
import { useStudioProject } from "../runtime/useStudioProject.js";
import { createNativeHostFixture } from "./support/native-host-port.js";
import { prepareProjects, type RestoreProjects } from "./support/restore-projects.js";
import "./support/warm-session-replica.js";

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn(), create: vi.fn(), list: vi.fn() }));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock("../components/CanvasSurfacePane.js", () => ({ CanvasSurfacePane: () => null }));
vi.mock("../runtime/useCanvasKitPreparation.js", () => ({ useCanvasKitPreparation: () => ({ status: "ready", canvasKit: {} }) }));
vi.mock("../../../platform/tauri/studio/projects.js", () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close, studioProjectEdit: vi.fn(),
  studioProjectCreate: native.create, studioProjectList: native.list, studioProjectResolveConflict: vi.fn(),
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

const chat = { id: "chat", kind: "chat" as const, title: "Existing chat", threadId: "thread-a",
  sessionId: null, harnessId: null, selectedModelId: null };
const pin = vi.fn();
const errors: string[] = [];
let projects: RestoreProjects;
let initial: WorkspaceTabsState;
let tabsNow: WorkspaceTabsState;
let splitNow: WorkspaceSplit | null;
let states: string[];
let root: Root;
let host: HTMLDivElement;

/** Mirrors root's wiring: the hook places the restored tab, the layout selects the right pane, the pane renders that tab. */
function Layout({ threadId }: { threadId: string }) {
  const [tabs, setTabs] = useState(initial);
  const [split, setSplit] = useState<WorkspaceSplit | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  tabsNow = tabs; splitNow = split;
  useCanvasTabCommands({ activeThreadId: threadId, workspaceTabsRef: tabsRef, setWorkspaceTabs: setTabs,
    setWorkspaceSplit: setSplit, setWorkspaceRailVisibility: vi.fn(), setRouteDirect: vi.fn(),
    pinCanvas: pin, releaseCanvasPin: vi.fn(), onError: (message) => errors.push(message) });
  const right = selectWorkspaceLayout(tabs, split).splitWorkspaceTab;
  return right && right.kind === "canvas" ? <Pane tab={right} /> : null;
}
function Pane({ tab }: { tab: CanvasWorkspaceTab }) {
  states.push(useStudioProject(tab).state);
  return <CanvasView tab={tab} bottomInset={0} onActivate={vi.fn()} onClose={vi.fn()} isFocused={() => true} />;
}
const mount = (threadId = "thread-a", strict = false) => {
  const tree = (
    <StudioWorkspaceProvider tabs={initial.tabs.filter((tab): tab is CanvasWorkspaceTab => tab.kind === "canvas")}   // the CURRENT test's restored Canvas slice
      accountKey="account" lifetimeKey="L1" onTabChange={vi.fn()}>
      <Layout threadId={threadId} />
    </StudioWorkspaceProvider>
  );
  return act(async () => root.render(strict ? <StrictMode>{tree}</StrictMode> : tree));
};
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion, { timeout: 4000 }); });
const quiet = () => act(async () => { for (let turn = 0; turn < 15; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const opens = (key: string) => native.open.mock.calls.filter((call) => call[0].slug === projects.slug(key)).length;

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  native.open.mockReset(); native.close.mockReset(); native.push.mockReset();
  vi.clearAllMocks();
  events.clear();
  errors.length = 0;
  states = [];
  const fx = await createNativeHostFixture();
  projects = await prepareProjects(fx, ["a"]);
  native.open.mockImplementation((args) => projects.open(args));
  native.close.mockImplementation((args) => projects.close(args));
  native.push.mockImplementation((args) => projects.push(args));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

test("control: a restored selected Canvas is placed right by the hook effect, opens its real project once and becomes ready", async () => {
  const canvas = { ...projects.tab("a", "thread-a"), pinned: true };
  initial = { tabs: [chat, canvas], activeId: canvas.id };
  await mount();
  await until(() => expect(states).toContain("ready"));
  await quiet();
  expect(splitNow).toEqual({ tabId: canvas.id, side: "right", group: "canvas" });
  expect(pin).toHaveBeenCalledExactlyOnceWith(canvas.id);
  expect(opens("a")).toBe(1);
  expect(native.create).not.toHaveBeenCalled();
  expect(native.list).not.toHaveBeenCalled();
  expect(errors).toEqual([]);
  expect(tabsNow.tabs.find((tab) => tab.id === canvas.id)).toEqual(canvas);   // durable identity unchanged
});

test("control: a Canvas-only restoration seeds one chat and still opens the project once", async () => {
  const canvas = projects.tab("a", "thread-a");
  initial = { tabs: [canvas], activeId: canvas.id };
  await mount();
  await until(() => expect(states).toContain("ready"));
  await quiet();
  expect(tabsNow.tabs.filter((tab) => tab.kind === "chat")).toHaveLength(1);
  expect(opens("a")).toBe(1);
});

test("control: StrictMode double effects on the restored path still open exactly once", async () => {
  const canvas = projects.tab("a", "thread-a");
  initial = { tabs: [chat, canvas], activeId: canvas.id };
  await mount("thread-a", true);
  await until(() => expect(states).toContain("ready"));
  await quiet();
  expect(opens("a")).toBe(1);
  expect(errors).toEqual([]);
});

test("control: a Canvas from another thread restores nothing and opens nothing", async () => {
  const canvas = projects.tab("a", "thread-a");
  initial = { tabs: [chat, canvas], activeId: canvas.id };
  await mount("thread-b");
  await quiet();
  expect(splitNow).toBeNull();
  expect(native.open).not.toHaveBeenCalled();
  expect(states).toEqual([]);
});
