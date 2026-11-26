// Exercise the real provider, CanvasView and session over bundled Host JSON;
// GPU and CSS theme resolution are stubbed; theme lifecycle has its own checks.
// Fault retirement-listener registration at
// the platform boundary to verify readiness, explicit retry and stale callbacks.
import { StrictMode, act } from "react";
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
// retiredGates: each `studio://retired` registration takes the next gate (in call order) and waits on it; all gates are released in finally/afterEach.
// retiredCallbacks records EVERY registration's real owner callback in call order (before its gate), so a test can deliver a stale registration's callback.
const fault = vi.hoisted(() => ({
  rejectRetired: 0, retiredGates: [] as Promise<void>[], retiredCallbacks: [] as Array<(payload: unknown) => void>,
}));
vi.mock("../components/CanvasSurfacePane.js", () => ({ CanvasSurfacePane: () => null }));
vi.mock("../runtime/useCanvasKitPreparation.js", () => ({
  useCanvasKitPreparation: () => ({ status: "ready", canvasKit: {} }),
}));
vi.mock("../runtime/presentation-theme.js", () => ({
  createPresentationTheme: () => ({
    dispose: vi.fn(),
    getPresentationTheme: () => ({
      floor: { r: 0, g: 0, b: 0, a: 0 },
      rulers: { background: { r: 0, g: 0, b: 0, a: 1 }, tick: { r: 0, g: 0, b: 0, a: 1 },
        text: { r: 0, g: 0, b: 0, a: 1 }, label: { r: 0, g: 0, b: 0, a: 1 } },
    }),
  }),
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
    if (name === "studio://retired") {
      fault.retiredCallbacks.push(callback);
      if (fault.rejectRetired > 0) { fault.rejectRetired--; throw new Error("retired listener unavailable"); }
      const gate = fault.retiredGates.shift();
      if (gate) await gate;
    }
    const set = events.get(name) ?? new Set();
    set.add(callback);
    events.set(name, set);
    return () => { set.delete(callback); };
  },
}));

let projects: RestoreProjects;
let root: Root;
let host: HTMLDivElement;
let owner: StudioWorkspaceOwner | null = null;
function Capture() { owner = useStudioWorkspace(); return null; }
let unmounted = false;                                              // set ONLY by a test that unmounts itself; any other cleanup fault must fail
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
};
const unmountNow = async () => { unmounted = true; await act(async () => root.unmount()); };
const retiredListeners = () => events.get("studio://retired")?.size ?? 0;
const view = (tab: CanvasWorkspaceTab) =>
  <CanvasView tab={tab} bottomInset={0} onActivate={vi.fn()} onClose={vi.fn()} isFocused={() => true} />;
const mount = (tab: CanvasWorkspaceTab, strict = false) => {
  const tree = (
    <StudioWorkspaceProvider tabs={[tab]} accountKey="account" lifetimeKey="L1" onTabChange={vi.fn()}>
      <Capture />
      {view(tab)}
    </StudioWorkspaceProvider>
  );
  return act(async () => root.render(strict ? <StrictMode>{tree}</StrictMode> : tree));
};
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion, { timeout: 4000 }); });
const quiet = () => act(async () => { for (let turn = 0; turn < 15; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const tryAgain = () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Try again");
const opens = () => native.open.mock.calls.length;

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  native.open.mockReset(); native.close.mockReset(); native.push.mockReset();
  vi.clearAllMocks();
  events.clear();
  fault.rejectRetired = 0;
  fault.retiredGates = [];
  fault.retiredCallbacks = [];
  owner = null;
  unmounted = false;
  const fx = await createNativeHostFixture();
  projects = await prepareProjects(fx, ["a"]);
  native.open.mockImplementation((args) => projects.open(args));
  native.close.mockImplementation((args) => projects.close(args));
  native.push.mockImplementation((args) => projects.push(args));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  if (!unmounted) await act(async () => root.unmount());           // any unrelated cleanup fault fails the test
  host.remove();
  vi.restoreAllMocks();
});

// ---- genuine RED expected on the current source ----

test("a rejected retirement registration leaves a Try again with zero native calls, and one explicit retry registers once and opens", async () => {
  fault.rejectRetired = 1;
  const tab = projects.tab("a", "thread-a");
  await mount(tab);
  await quiet();
  expect(opens()).toBe(0);                                         // fail closed: nothing opens without the retirement listener
  expect(retiredListeners()).toBe(0);
  expect(tryAgain()).toBeDefined();                                // current source: undefined (pane stuck in "Opening")
  await act(async () => { tryAgain()?.click(); });
  await until(() => expect(opens()).toBe(1));
  expect(retiredListeners()).toBe(1);                              // exactly one fresh registration, no second listener
});

// ---- controls ----

test("control: a healthy cold mount registers one listener and opens once", async () => {
  const tab = projects.tab("a", "thread-a");
  await mount(tab);
  await until(() => expect(opens()).toBe(1));
  await quiet();
  expect(retiredListeners()).toBe(1);
  expect(opens()).toBe(1);
});

test("control: StrictMode cold mount opens once and keeps exactly one live listener", async () => {
  const tab = projects.tab("a", "thread-a");
  await mount(tab, true);
  await until(() => expect(opens()).toBe(1));
  await quiet();
  expect(retiredListeners()).toBe(1);                              // the stale registration only unsubscribes
  expect(opens()).toBe(1);
});

test("control: a registration that resolves after unmount unsubscribes itself and opens nothing", async () => {
  const late = gate();
  fault.retiredGates = [late.promise];
  const tab = projects.tab("a", "thread-a");
  try {
    await mount(tab);
    await quiet();
    await unmountNow();
  } finally { late.release(); }
  await quiet();
  expect(retiredListeners()).toBe(0);
  expect(opens()).toBe(0);
});

test("control: staggered StrictMode, the stale first registration resolving while the replacement is pending authorizes nothing", async () => {
  const first = gate();
  const replacement = gate();
  fault.retiredGates = [first.promise, replacement.promise];       // dev StrictMode registers twice: mount, cleanup, mount
  const tab = projects.tab("a", "thread-a");
  try {
    await mount(tab, true);
    await quiet();
    first.release();                                               // the stale registration resolves while the replacement is still pending
    await quiet();
    expect(opens()).toBe(0);                                       // it must not authorize an open
    expect(retiredListeners()).toBe(0);                            // its only effect is exact unsubscribe
    replacement.release();
    await until(() => expect(opens()).toBe(1));
    await quiet();
    expect(retiredListeners()).toBe(1);                            // exactly the replacement stays bound
    expect(opens()).toBe(1);
  } finally { first.release(); replacement.release(); }
});

// Deliver the old registration's actual callback after cleanup, while its
// replacement is still pending. Only the current generation may retire the owner.

test("a stale registration's retirement callback delivered while the replacement is pending cannot poison the new generation", async () => {
  const first = gate();
  const replacement = gate();
  fault.retiredGates = [first.promise, replacement.promise];
  const tab = projects.tab("a", "thread-a");
  try {
    await mount(tab, true);
    await quiet();
    expect(fault.retiredCallbacks).toHaveLength(2);                // StrictMode: the first (stale) and the replacement registration
    first.release();
    await quiet();
    const stale = fault.retiredCallbacks[0];
    await act(async () => { stale?.({}); });                        // DELIVER the old owner callback after cleanup, replacement still pending
    await quiet();
    expect(opens()).toBe(0);
    replacement.release();
    await until(() => expect(opens()).toBe(1));                    // candidate: the owner was retired by the stale callback, so nothing ever opens
    await quiet();
    expect(opens()).toBe(1);
    expect(retiredListeners()).toBe(1);
    expect(tryAgain()).toBeUndefined();                            // not a refusal pane: the replacement generation is healthy
  } finally { first.release(); replacement.release(); }
});

test("control: the CURRENT registration's callback retires immediately; no session stays editable and nothing native is called afterwards", async () => {
  const tab = projects.tab("a", "thread-a");
  await mount(tab);
  await until(() => expect(opens()).toBe(1));
  await quiet();
  expect(owner?.lookup(tab)).not.toBeNull();                       // admitted and live before retirement
  const current = fault.retiredCallbacks.at(-1);
  expect(current).toBeDefined();
  native.push.mockClear(); native.close.mockClear();
  await act(async () => { current?.({}); });
  await quiet();
  expect(owner?.lookup(tab)).toBeNull();                           // retired at once: no editable session remains
  expect(owner?.admit(tab)).toBe("This tab is unavailable right now. Try again.");
  expect(opens()).toBe(1);                                         // nothing reopens
  expect(native.push).not.toHaveBeenCalled();
  expect(native.close).not.toHaveBeenCalled();
});
