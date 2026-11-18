// S7 owning coverage of Canvas settlement: features/studio/__tests__/settle-ownership.test.tsx, same directory/fixtures as
// provider-lifecycle.test.tsx and cleanup-lane.test.tsx. Actual RED/GREEN evidence is recorded by the supervisor (proof ledger in
// PI-IMPLEMENTATION-MANIFEST.md), never in this file.
//
// Canonical 11.3: a fenced, missing or uncertain owner REFUSES leaving. Actual Provider, session and queue over the real
// bundled Host child (native JSON); only the finite platform commands and event delivery are mocked. The historical autosave
// pause has no UI wire port; durable restart and failed-save checks live in native-host-port.test.ts.
//
// Cases: healthy/lifetime controls must allow leaving; host-failed / project-missing / failed-open / uncertain-native-command
// owners with an EMPTY queue must REFUSE leaving until recovery succeeds. Controls pass on the same source before and after the
// owner repair, so they are not evidence of the repair.
import { act, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createNativeHostFixture } from "./support/native-host-port.js";
import "./support/warm-session-replica.js";
import { NavigationGuardContext } from "../../../components/navigation-guard/public.js";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { StudioWorkspaceProvider } from "../components/StudioWorkspaceProvider.js";
import type { StudioProjectView } from "../model/project-view.js";
import { useStudioProject } from "../runtime/useStudioProject.js";
import { useStudioWorkspace } from "../runtime/workspace-context.js";

const native = vi.hoisted(() => ({
  open: vi.fn(), close: vi.fn(), push: vi.fn(), edit: vi.fn(),
}));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock("../../../platform/tauri/studio/projects.js", () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close, studioProjectEdit: native.edit,
  studioProjectCreate: vi.fn(), studioProjectList: vi.fn(), studioProjectResolveConflict: vi.fn(),
}));
vi.mock("../../../platform/tauri/studio/sync.js", () => ({
  studioSyncPush: native.push, studioUndo: vi.fn(), studioRedo: vi.fn(),
  studioViewportReport: vi.fn(), studioSelectionReport: vi.fn(),
}));
vi.mock("../../../platform/tauri/events.js", () => ({
  on: async (name: string, callback: (payload: unknown) => void) => {
    const callbacks = events.get(name) ?? new Set();
    callbacks.add(callback);
    events.set(name, callbacks);
    return () => { callbacks.delete(callback); };
  },
}));

let root: Root;
let container: HTMLDivElement;
let tab: CanvasWorkspaceTab;
let view: StudioProjectView;
let owner: ReturnType<typeof useStudioWorkspace>;
let confirmLeave: () => Promise<boolean>;
const outerConfirm = vi.fn(async () => true);

function Pane() {
  owner = useStudioWorkspace();
  view = useStudioProject(tab);
  confirmLeave = useContext(NavigationGuardContext)!.confirmLeave;
  return null;
}
const emit = (name: string, payload: unknown) =>
  act(async () => { for (const callback of [...(events.get(name) ?? [])]) callback(payload); });
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion); });
const leave = async () => {
  let allowed = true;
  await act(async () => { allowed = await confirmLeave(); });
  return allowed;
};
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function fixture() {
  const host = await createNativeHostFixture();
  tab = {
    id: "canvas-tab", kind: "canvas", projectId: host.projectId, threadId: "thread",
    slug: "canvas", title: "Canvas", pageId: null,
  };
  native.open.mockImplementation((args: { client_id: string; state_vector?: string }) =>
    host.open(args.client_id, args.state_vector || undefined));
  native.push.mockImplementation((args: { client_id: string; update: string; origin: { label: string } }) =>
    host.call("sync.push", {
      clientId: args.client_id, update: args.update,
      origin: { actor: "person:test", label: args.origin.label },
    }));
  native.close.mockResolvedValue({});
  return host;
}
async function mountReady() {
  await act(async () => root.render(
    <NavigationGuardContext.Provider value={{ registerLeaveGuard: vi.fn(), confirmLeave: outerConfirm }}>
      <StudioWorkspaceProvider tabs={[tab]} accountKey="account" lifetimeKey="account/thread" onTabChange={vi.fn()}>
        <Pane />
      </StudioWorkspaceProvider>
    </NavigationGuardContext.Provider>,
  ));
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  events.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

// ---- healthy controls (pass before and after) ----

test("control: a ready owner with nothing pending may be left and consults the outer guard once", async () => {
  await fixture(); await mountReady();
  await until(() => expect(view.state).toBe("ready"));
  expect(await leave()).toBe(true);
  expect(outerConfirm).toHaveBeenCalledOnce();
});

test("control: leaving waits for an opening owner and then succeeds", async () => {
  await fixture();
  const gate = deferred();
  const real = native.open.getMockImplementation()!;
  native.open.mockImplementation(async (args: never) => { await gate.promise; return real(args); });
  await mountReady();
  await until(() => expect(native.open).toHaveBeenCalledOnce());
  let allowed: boolean | null = null;
  const pending = act(async () => { allowed = await confirmLeave(); });
  await act(async () => gate.resolve());
  await pending;
  expect(view.state).toBe("ready");
  expect(allowed).toBe(true);
});

test("control: a delayed native rename that succeeds is awaited, applied and leaving is allowed", async () => {
  const host = await fixture();
  const execute = deferred();
  native.edit.mockImplementation(async (args: { client_id: string; edit: unknown; state_vector?: string }) => {
    await execute.promise;
    return host.call("project.edit", { clientId: args.client_id, edit: args.edit, stateVector: args.state_vector });
  });
  await mountReady();
  await until(() => expect(view.state).toBe("ready"));
  await act(async () => { void owner.renameTab(tab.id, "Late title"); });
  await until(() => expect(native.edit).toHaveBeenCalledOnce());
  let allowed: boolean | null = null;
  const pending = act(async () => { allowed = await confirmLeave(); });
  await act(async () => execute.resolve());
  await pending;
  expect(allowed).toBe(true);
  expect(view.project!.meta.get("title")).toBe("Late title");
});

// ---- never-started control (canonical 11.3: a never-started session owns no native work) ----

// Canonical 11.2: render never allocates a session. The entry is admitted from an effect after the owner is ready, and start()
// is deliberately never called: no open, no client, and settlement must still treat it as owning no native work.
let admitted: unknown = null;
function NeverStarted() {
  owner = useStudioWorkspace();
  confirmLeave = useContext(NavigationGuardContext)!.confirmLeave;
  useEffect(() => {
    let stale = false;
    void owner.ready.then(() => { if (!stale) admitted = owner.admit(tab); });
    return () => { stale = true; };
  }, []);
  return null;
}
test("control: a created but never started owner owns no native work and leaving is allowed", async () => {
  await fixture();
  admitted = null;
  await act(async () => root.render(
    <NavigationGuardContext.Provider value={{ registerLeaveGuard: vi.fn(), confirmLeave: outerConfirm }}>
      <StudioWorkspaceProvider tabs={[tab]} accountKey="account" lifetimeKey="account/thread" onTabChange={vi.fn()}>
        <NeverStarted />
      </StudioWorkspaceProvider>
    </NavigationGuardContext.Provider>,
  ));
  await until(() => expect(admitted).not.toBeNull());   // the effect admitted a live entry (not refusal copy) without starting it
  expect(typeof admitted).not.toBe("string");
  expect(native.open).not.toHaveBeenCalled();
  expect(await leave()).toBe(true);
  expect(outerConfirm).toHaveBeenCalledOnce();
});

// ---- lifetime/cleanup controls (pass before and after; cleanup uses close, never settle) ----

const renderWith = (lifetime: string, show: boolean) => act(async () => root.render(
  <NavigationGuardContext.Provider value={{ registerLeaveGuard: vi.fn(), confirmLeave: outerConfirm }}>
    <StudioWorkspaceProvider tabs={show ? [tab] : []} accountKey="account" lifetimeKey={lifetime} onTabChange={vi.fn()}>
      {show && <Pane />}
    </StudioWorkspaceProvider>
  </NavigationGuardContext.Provider>,
));

test("control: a host-failed owner paused by a lifetime change recovers, drains and closes once", async () => {
  await fixture();
  await renderWith("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  await emit("studio://host", { state: "failed" });
  await renderWith("account/two", false);
  await until(() => expect(native.close).toHaveBeenCalledOnce());
  expect(native.open).toHaveBeenCalledTimes(2); // recovery open before the native close
});

test("control: a failed cleanup entry does not deny composed leave of the active surface", async () => {
  await fixture();
  native.close.mockRejectedValue(new Error("Finite response unavailable"));
  await renderWith("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  await renderWith("account/two", false);
  await until(() => expect(native.close).toHaveBeenCalledOnce());
  await renderWith("account/two", false);
  expect(await owner.settleAll()).toBe(true);
});

// ---- refusal cases (an owner that is fenced, missing, failed or uncertain must refuse leaving) ----

test("host failed with an empty queue refuses leaving until recovery succeeds", async () => {
  await fixture(); await mountReady();
  await until(() => expect(view.state).toBe("ready"));
  await emit("studio://host", { state: "failed" });
  expect(view.state).toBe("failed");
  expect(await leave()).toBe(false);
  expect(outerConfirm).not.toHaveBeenCalled();
  await act(async () => { await view.retry(); });
  await until(() => expect(view.state).toBe("ready"));
  expect(await leave()).toBe(true);
});

test("a missing project refuses leaving", async () => {
  const host = await fixture(); await mountReady();
  await until(() => expect(view.state).toBe("ready"));
  await emit("studio://project-state", { projectId: host.projectId, state: "missing" });
  expect(view.state).toBe("missing");
  expect(await leave()).toBe(false);
  expect(outerConfirm).not.toHaveBeenCalled();
});

test("a failed open refuses leaving; a later successful retry allows it", async () => {
  await fixture();
  const real = native.open.getMockImplementation()!;
  native.open.mockRejectedValueOnce(new Error("Finite response unavailable"));
  await mountReady();
  await until(() => expect(view.state).toBe("failed"));
  expect(await leave()).toBe(false);
  native.open.mockImplementation(real);
  await act(async () => { await view.retry(); });
  expect(await leave()).toBe(true);
});

test("a delayed native rename that becomes uncertain refuses leaving even though its queue is empty", async () => {
  const host = await fixture();
  const execute = deferred();
  native.edit.mockImplementation(async (args: { client_id: string; edit: unknown; state_vector?: string }) => {
    await execute.promise;
    await host.call("project.edit", { clientId: args.client_id, edit: args.edit, stateVector: args.state_vector });
    throw new Error("Finite response unavailable"); // committed, reply lost
  });
  await mountReady();
  await until(() => expect(view.state).toBe("ready"));
  await act(async () => { void owner.renameTab(tab.id, "Uncertain title").catch(() => undefined); });
  await until(() => expect(native.edit).toHaveBeenCalledOnce());
  let allowed: boolean | null = null;
  const pending = act(async () => { allowed = await confirmLeave(); });
  await act(async () => execute.resolve());
  await pending;
  expect(view.state).toBe("failed");
  expect(allowed).toBe(false);
  expect(outerConfirm).not.toHaveBeenCalled();
});
