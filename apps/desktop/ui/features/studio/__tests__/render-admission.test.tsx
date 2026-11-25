// Render the real provider and CanvasView inside an error boundary, using
// bundled Host JSON and a stubbed GPU surface. Admission refusals must stay
// inside the pane without render allocation or a thirteenth retained project.
import { Component, act, useEffect, type ReactNode } from "react";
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
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock("../components/CanvasSurfacePane.js", () => ({ CanvasSurfacePane: () => null }));
vi.mock("../runtime/useCanvasKitPreparation.js", () => ({
  useCanvasKitPreparation: () => ({ status: "ready", canvasKit: {} }),
}));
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

const errors: string[] = [];
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { errors.push(error.message); }
  render() { return this.state.failed ? <div data-boundary="caught" /> : this.props.children; }
}
let owner: StudioWorkspaceOwner;
let projects: RestoreProjects;
let root: Root;
let host: HTMLDivElement;
const claim = (current: StudioWorkspaceOwner, tab: CanvasWorkspaceTab) => {
  const legacy = current as unknown as {
    admit?: (value: CanvasWorkspaceTab) => unknown;
    session?: (value: CanvasWorkspaceTab) => unknown;
  };
  return legacy.admit ? legacy.admit(tab) : legacy.session?.(tab);
};
function Capture() { owner = useStudioWorkspace(); return null; }
/** Fills the owner map from an EFFECT (retained hidden tabs: no pane, no start), never from render. */
function Fill({ tabs }: { tabs: readonly CanvasWorkspaceTab[] }) {
  const current = useStudioWorkspace();
  useEffect(() => { for (const tab of tabs) claim(current, tab); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
const view = (tab: CanvasWorkspaceTab) =>
  <CanvasView tab={tab} bottomInset={0} onActivate={vi.fn()} onClose={vi.fn()} isFocused={() => true} />;
const mount = (children: ReactNode) =>
  act(async () => root.render(
    <Boundary>
      <StudioWorkspaceProvider tabs={[]} accountKey="account" lifetimeKey="L1" onTabChange={vi.fn()}>
        <Capture />
        {children}
      </StudioWorkspaceProvider>
    </Boundary>,
  ));
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion, { timeout: 4000 }); });
const quiet = () => act(async () => { for (let turn = 0; turn < 15; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); });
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
  errors.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});   // React logs caught render errors; the boundary records them
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

// ---- genuine RED expected on the unchanged source ----

test("after native retirement a mounted CanvasView does not throw during render", async () => {
  await setup(["a"]);
  const tab = projects.tab("a", "thread-a");
  await mount(view(tab));
  await until(() => expect(native.open).toHaveBeenCalledOnce());
  await quiet();
  await act(async () => { for (const callback of [...(events.get("studio://retired") ?? [])]) callback({}); });
  await quiet();
  expect(errors).toEqual([]);                                   // baseline: ["Canvas workspace is no longer active"]
  expect(host.querySelector('[data-boundary="caught"]')).toBeNull();
});

test("a thirteenth canvas view at the twelve entry cap does not throw and opens nothing", async () => {
  const keys = [...Array.from({ length: 12 }, (_, i) => `f${i}`), "x"];
  await setup(keys);
  const filled = keys.slice(0, 12).map((key) => projects.tab(key, "thread-a"));
  const extra = projects.tab("x", "thread-a");
  await mount(<Fill tabs={filled} />);                          // initial commit: twelve owners admitted from the effect, no panes
  await mount(<><Fill tabs={filled} />{view(extra)}</>);        // only now does the extra canvas view appear
  await quiet();
  expect(errors).toEqual([]);                                   // baseline: ["Close a canvas or video before opening another."]
  expect(owner.refusal(null)).toBe("Close a canvas or video before opening another.");   // still twelve owners, no thirteenth
  expect(native.open.mock.calls.some((call) => call[0].slug === projects.slug("x"))).toBe(false);
});

// ---- controls (pass before and after) ----

test("control: the twelfth canvas view is admitted and opens its real project", async () => {
  const keys = [...Array.from({ length: 11 }, (_, i) => `f${i}`), "x"];
  await setup(keys);
  const filled = keys.slice(0, 11).map((key) => projects.tab(key, "thread-a"));
  const last = projects.tab("x", "thread-a");
  await mount(<Fill tabs={filled} />);
  await mount(<><Fill tabs={filled} />{view(last)}</>);
  await until(() => expect(native.open.mock.calls.some((call) => call[0].slug === projects.slug("x"))).toBe(true));
  expect(errors).toEqual([]);
});

test("control: a healthy single canvas view renders without any error", async () => {
  await setup(["a"]);
  await mount(view(projects.tab("a", "thread-a")));
  await until(() => expect(native.open).toHaveBeenCalledOnce());
  await quiet();
  expect(errors).toEqual([]);
  expect(host.querySelector("section")).not.toBeNull();
});
