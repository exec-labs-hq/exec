// Session admission remains bound to the exact tab, thread and provider lifetime.
// These hook controls use real project identities and the bundled Host JSON.
import { StrictMode, act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { StudioWorkspaceProvider } from "../components/StudioWorkspaceProvider.js";
import type { StudioSession } from "../runtime/project-session.js";
import { useStudioSession } from "../runtime/useStudioSession.js";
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

interface Render { projectId: string; session: StudioSession | null; state: string; refusal: string | null }
const renders: Render[] = [];
let owner: StudioWorkspaceOwner;
let projects: RestoreProjects;
let root: Root;
let host: HTMLDivElement;
/** Records EVERY render's result, so a captured old session on a new tab is visible even for one commit. */
function Probe({ tab }: { tab: CanvasWorkspaceTab }) {
  owner = useStudioWorkspace();
  const result = useStudioSession(tab);
  renders.push({ projectId: tab.projectId, session: result.session, state: result.view.state, refusal: result.refusal });
  useEffect(() => {}, []);
  return null;
}
const mount = (tab: CanvasWorkspaceTab, strict = false, lifetimeKey = "L1") => {
  const tree = (
    <StudioWorkspaceProvider tabs={[]} accountKey="account" lifetimeKey={lifetimeKey} onTabChange={vi.fn()}>
      <Probe tab={tab} />
    </StudioWorkspaceProvider>
  );
  return act(async () => root.render(strict ? <StrictMode>{tree}</StrictMode> : tree));
};
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion, { timeout: 4000 }); });
const quiet = () => act(async () => { for (let turn = 0; turn < 15; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const opens = (key: string) => native.open.mock.calls.filter((call) => call[0].slug === projects.slug(key)).length;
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
  renders.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

test("control: switching the tab to another project never renders the old session for the new project", async () => {
  await setup(["a", "b"]);
  const a = projects.tab("a", "thread-a");
  const b = projects.tab("b", "thread-a");
  await mount(a);
  await until(() => expect(renders.some((item) => item.projectId === a.projectId && item.state === "ready")).toBe(true));
  const sessionA = renders.findLast((item) => item.projectId === a.projectId)!.session;
  expect(sessionA).not.toBeNull();
  renders.length = 0;
  await mount(b);
  await until(() => expect(renders.some((item) => item.projectId === b.projectId && item.state === "ready")).toBe(true));
  for (const item of renders.filter((entry) => entry.projectId === b.projectId)) expect(item.session).not.toBe(sessionA);
});

test("control: the same project under another thread is inert until its own admission and never rebinds", async () => {
  await setup(["a"]);
  const first = projects.tab("a", "thread-a");
  const other = projects.tab("a", "thread-b");
  await mount(first);
  await until(() => expect(renders.some((item) => item.state === "ready")).toBe(true));
  const original = renders.findLast((item) => item.session)!.session;
  renders.length = 0;
  await mount(other);
  await quiet();
  const forOther = renders.filter((item) => item.projectId === other.projectId);
  expect(forOther.every((item) => item.session !== original)).toBe(true);
  expect(owner.lookup(other)).toBeNull();
  expect(opens("a")).toBe(1);                                    // the foreign thread opened nothing
});

test("control: StrictMode double effects admit and open the project exactly once", async () => {
  await setup(["a"]);
  const tab = projects.tab("a", "thread-a");
  await mount(tab, true);
  await until(() => expect(renders.some((item) => item.state === "ready")).toBe(true));
  await quiet();
  expect(opens("a")).toBe(1);
  expect(renders.findLast((item) => item.session)?.refusal).toBeNull();
  expect(owner.lookup(tab)).not.toBeNull();
});

test("control: a same-account lifetime change never renders the old session, and the pane readmits a fresh one once cleanup ends", async () => {
  await setup(["a"]);
  const tab = projects.tab("a", "thread-a");
  await mount(tab);
  await until(() => expect(renders.some((item) => item.state === "ready")).toBe(true));
  const old = renders.findLast((item) => item.session)!.session;
  renders.length = 0;
  const closing = Promise.withResolvers<unknown>();
  const realClose = native.close.getMockImplementation()!;
  native.close.mockImplementation((args) => closing.promise.then(() => realClose(args)));
  await mount(tab, false, "L2");                                 // owner.advance pauses the entry into cleanup
  await quiet();
  expect(owner.lookup(tab)).toBeNull();                          // authoritative: cleanup entries are not live
  expect(renders.findLast(() => true)!.session).toBeNull();
  expect(renders.findLast(() => true)!.refusal).not.toBeNull();  // the pane says it is closing, it is not blank
  expect(opens("a")).toBe(1);                                    // nothing reopens while the old client is closing
  await act(async () => closing.resolve(undefined));
  await quiet();                                                 // the close finishes, the cleanup entry is dropped, the pane readmits
  await until(() => expect(renders.findLast(() => true)!.session).not.toBeNull());
  const fresh = renders.findLast(() => true)!.session;
  expect(fresh).not.toBe(old);                                   // a new lifetime, never the captured old session
  expect(owner.lookup(tab)).toBe(fresh);
  expect(opens("a")).toBe(2);
  expect(renders.filter((item) => item.session === old).length).toBeLessThanOrEqual(1);   // at most the commit before advance
});
