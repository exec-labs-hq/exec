// UNRUN OWNING TESTS for the M5 always-mounted theme owner, authored against the UNCHANGED production CanvasView/useCanvasSurface.
// Single-file command: npm --prefix apps/desktop exec vitest -- run ui/features/studio/__tests__/theme-owner-ordering.test.tsx
// Prerequisites: accepted native JSON helper (support/native-host-port.js, support/restore-projects.ts) copied beside this file.
// Only ../runtime/presentation-theme.js, the CanvasKit loader and the GPU-bound input factories are mocked; the real CanvasView, provider,
// pane and useCanvasSurface run. MutationObserver is wrapped so live observers on documentElement are counted (ownership evidence).
// Classification: tests 1-2 assert the ACCEPTED contract (one observer owned by the always-mounted view while loading/failed) and are the
// expected genuine RED on unchanged source (no observer exists there until a surface mounts); tests 3-6 are CONTROLS expected GREEN before and after.
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CanvasView } from "../components/CanvasView.js";
import { StudioWorkspaceProvider } from "../components/StudioWorkspaceProvider.js";
import { createNativeHostFixture, type NativeHostFixture } from "./support/native-host-port.js";
import { prepareProjects, type RestoreProjects } from "./support/restore-projects.js";
import "./support/warm-session-replica.js";

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn() }));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
const theme = vi.hoisted(() => ({ failNext: 0, failAfter: false, creations: 0, onError: null as null | ((e: unknown) => void) }));
const surface = vi.hoisted(() => ({ mounts: [] as Array<{ getPresentationTheme?: () => unknown }>, requestRender: vi.fn() }));
const canvasKit = vi.hoisted(() => ({ promise: Promise.resolve({}) }));        // ONE actual cached, already-resolved Promise
vi.mock("../runtime/canvaskit-loader.js", () => ({ loadStudioCanvasKit: () => canvasKit.promise }));
vi.mock("@exec-studio/input", async (original) => ({
  ...(await original<typeof import("@exec-studio/input")>()),
  createCanvasSurface: () => ({
    mount: (_canvas: unknown, options: { getPresentationTheme?: () => unknown }) => { surface.mounts.push(options); },
    unmount: vi.fn(), requestRender: surface.requestRender,
  }),
  createCanvasInput: () => ({
    attach: vi.fn(), detach: vi.fn(), settleInteractions: vi.fn(),
    onCursorChange: () => () => {}, onContextMenu: () => () => {},
  }),
}));
vi.mock("../runtime/presentation-theme.js", () => ({
  createPresentationTheme: (onChange: () => void, onError: (error: unknown) => void) => {
    theme.creations++;
    theme.onError = onError;
    if (theme.failNext > 0) { theme.failNext--; throw new Error("Canvas theme token is unavailable: --canvas-floor"); }
    const value = { floor: { r: 0, g: 0, b: 0, a: 0 }, rulers: {} };
    const observer = new MutationObserver(() => { if (theme.failAfter) onError(new Error("later")); else onChange(); });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
    return { getPresentationTheme: () => value, dispose: () => observer.disconnect() };
  },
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
    set.add(callback); events.set(name, set);
    return () => { set.delete(callback); };
  },
}));

// Live observers on documentElement: created minus disconnected.
const OriginalObserver = globalThis.MutationObserver;
let live = new Set<object>();
class CountingObserver extends OriginalObserver {
  observe(target: Node, options?: MutationObserverInit) {
    if (target === document.documentElement) live.add(this);
    super.observe(target, options);
  }
  disconnect() { live.delete(this); super.disconnect(); }
}
let fx: NativeHostFixture | null = null;     // the accepted helper does NOT dispose itself: teardown owns it
let projects: RestoreProjects;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let gate: { promise: Promise<void>; release: () => void } | null = null;
let pendingOpen: Promise<unknown> | null = null;
const quiet = () => act(async () => {
  await Promise.resolve();
  if (pendingOpen) await pendingOpen.catch(() => {});
  for (let turn = 0; turn < 15; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
});
const waitForSurface = () => vi.waitFor(async () => {
  await act(async () => {});
  expect(surface.mounts).toHaveLength(1);
}, { timeout: 3_000 });
const mount = (strict = false) => {
  const tab = projects.tab("a", "thread-a");
  const tree = (
    <StudioWorkspaceProvider tabs={[tab]} accountKey="account" lifetimeKey="L1" onTabChange={vi.fn()}>
      <CanvasView tab={tab} bottomInset={0} onActivate={vi.fn()} onClose={vi.fn()} isFocused={() => true} />
    </StudioWorkspaceProvider>
  );
  return act(async () => root!.render(strict ? <StrictMode>{tree}</StrictMode> : tree));
};
const failedPane = () => [...host!.querySelectorAll("button")].find((button) => button.textContent === "Try again");

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fx = null; root = null; host = null; gate = null;                      // teardown guards read these even if this hook fails early
  globalThis.MutationObserver = CountingObserver as typeof MutationObserver;
  live = new Set();
  native.open.mockReset(); native.close.mockReset(); native.push.mockReset();
  theme.failNext = 0; theme.failAfter = false; theme.creations = 0; theme.onError = null;
  surface.mounts = []; surface.requestRender.mockReset();
  events.clear();
  let release!: () => void;
  let released = false;
  pendingOpen = null;
  const current = { promise: new Promise<void>((resolve) => { release = resolve; }), release: () => { released = true; release(); } };
  gate = current;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  fx = await createNativeHostFixture();                                  // assigned BEFORE the next await so teardown can dispose it
  projects = await prepareProjects(fx, ["a"]);
  native.open.mockImplementation(async (args) => {
    await current.promise;
    const call = projects.open(args);
    if (released) pendingOpen = call;
    return call;
  });
  native.close.mockImplementation((args) => projects.close(args));
  native.push.mockImplementation((args) => projects.push(args));
});
// Fixture correction (not a behavior repair): unmount, then dispose the real Host fixture and wait for its physical owner. Every teardown
// failure is collected and rethrown after all steps ran, so none is ignored and a failed beforeEach is not masked by a teardown TypeError.
afterEach(async () => {
  const failures: unknown[] = [];
  gate?.release();
  const mountedRoot = root;
  if (mountedRoot) { try { await act(async () => mountedRoot.unmount()); } catch (error) { failures.push(error); } }
  host?.remove();
  globalThis.MutationObserver = OriginalObserver;
  vi.restoreAllMocks();
  const fixture = fx;
  fx = null;
  if (fixture) { try { await fixture.dispose(); } catch (error) { failures.push(error); } }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "theme-owner-ordering teardown failed");
});

test("while the pane is still loading the always-mounted view already owns exactly one theme observer", async () => {
  await mount();
  await quiet();                                           // native open is gated: loading, no editor, no surface
  expect(host!.querySelector("section")).not.toBeNull();
  expect(surface.mounts).toHaveLength(0);
  expect(live.size).toBe(1);                               // unchanged source: 0 (the sole observer needs a surface)
});

test("while the pane is failed the view still owns exactly one theme observer", async () => {
  native.open.mockImplementation(async () => { throw new Error("open failed"); });
  await mount();
  await quiet();
  expect(failedPane()).toBeDefined();
  expect(surface.mounts).toHaveLength(0);
  expect(live.size).toBe(1);                               // unchanged source: 0
});

test("control: healthy cached CanvasKit Promise mounts the surface once with a non-null theme and one observer", async () => {
  await mount();
  gate!.release();
  await quiet();
  await waitForSurface();
  expect(surface.mounts[0]?.getPresentationTheme?.()).not.toBeNull();
  expect(live.size).toBe(1);
});

test("control: StrictMode double mount leaves one live observer and one surface mount", async () => {
  await mount(true);
  gate!.release();
  await quiet();
  await waitForSurface();
  expect(live.size).toBe(1);
});

test("control: an initial missing token fails the pane, and an explicit retry after repair mounts once", async () => {
  theme.failNext = 1;
  await mount();
  gate!.release();
  await quiet();
  expect(failedPane()).toBeDefined();
  expect(surface.mounts).toHaveLength(0);
  await act(async () => { failedPane()?.click(); });
  await quiet();
  expect(surface.mounts).toHaveLength(1);
  expect(live.size).toBe(1);
});

test("control: a later resolution failure keeps the last valid theme for the mounted surface and fails the pane", async () => {
  await mount();
  gate!.release();
  await quiet();
  const getter = surface.mounts[0]?.getPresentationTheme;
  const before = getter?.();
  theme.failAfter = true;
  await act(async () => { document.documentElement.setAttribute("data-theme", "light"); });
  await quiet();
  expect(getter?.()).toBe(before);
  expect(failedPane()).toBeDefined();
});
