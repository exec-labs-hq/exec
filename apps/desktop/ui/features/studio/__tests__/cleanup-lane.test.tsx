// S7 owning regression (proof status lives in PI-IMPLEMENTATION-MANIFEST.md). Actual Provider/session/queue over the real bundled Host child (native JSON)
// with only finite platform commands and event delivery mocked. The historical autosave pause has no UI port;
// durable restart and failed-save checks live in native-host-port.test.ts at the same wire boundary.
import { act, useContext } from "react";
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
import { at } from "./support/at.js";

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn() }));
vi.mock("../../../platform/tauri/studio/projects.js", () => ({
  studioProjectOpen: native.open,
  studioProjectClose: native.close,
  studioProjectEdit: vi.fn(),
  studioProjectCreate: vi.fn(),
  studioProjectList: vi.fn(),
  studioProjectResolveConflict: vi.fn(),
}));
vi.mock("../../../platform/tauri/studio/sync.js", () => ({
  studioSyncPush: native.push,
  studioUndo: vi.fn(),
  studioRedo: vi.fn(),
  studioViewportReport: vi.fn(),
  studioSelectionReport: vi.fn(),
}));
vi.mock("../../../platform/tauri/events.js", () => ({
  on: async () => () => {},
}));
vi.mock("../../../platform/tauri/studio/fonts.js", () => ({
  studioFontsList: vi.fn(),
  studioFontBytes: vi.fn(),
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
function App({ lifetime, show }: { lifetime: string; show: boolean }) {
  return (
    <NavigationGuardContext.Provider
      value={{ registerLeaveGuard: vi.fn(), confirmLeave: outerConfirm }}
    >
      <StudioWorkspaceProvider
        tabs={show ? [tab] : []}
        accountKey="account"
        lifetimeKey={lifetime}
        onTabChange={vi.fn()}
      >
        {show && <Pane />}
      </StudioWorkspaceProvider>
    </NavigationGuardContext.Provider>
  );
}
const render = (lifetime: string, show: boolean) =>
  act(async () => root.render(<App lifetime={lifetime} show={show} />));
const until = (assertion: () => void) =>
  act(async () => {
    await vi.waitFor(assertion);
  });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const retryButton = () =>
  Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "Try again",
  );

async function fixture() {
  const host = await createNativeHostFixture();
  tab = {
    id: "canvas-tab",
    kind: "canvas",
    projectId: host.projectId,
    threadId: "thread-one",
    slug: "canvas",
    title: "Canvas",
    pageId: null,
  };
  native.open.mockImplementation((args: { client_id: string; state_vector?: string }) =>
    host.open(args.client_id, args.state_vector || undefined),
  );
  native.push.mockImplementation(
    (args: { client_id: string; update: string; origin: { label: string } }) =>
      host.call("sync.push", {
        clientId: args.client_id,
        update: args.update,
        origin: { actor: "person:test", label: args.origin.label },
      }),
  );
  native.close.mockResolvedValue({});
  return host;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("thread replacement drains exact admitted bytes before one close of the same native client", async () => {
  const host = await fixture();
  const accepted = deferred();
  const reply = deferred();
  native.push.mockImplementationOnce(
    async (args: { client_id: string; update: string; origin: { label: string } }) => {
      const result = await host.call("sync.push", {
        clientId: args.client_id,
        update: args.update,
        origin: { actor: "person:test", label: args.origin.label },
      });
      accepted.resolve();
      await reply.promise;
      return result;
    },
  );
  await render("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  const { clientId } = view;
  const old = view.project!;
  const pageId = old.pages.get(0)!;
  await act(async () => {
    view.editor!.updateNodeWithUndo(pageId, { name: "First" }, "First");
    view.editor!.updateNodeWithUndo(pageId, { name: "Second" }, "Second");
  });
  await accepted.promise;
  await render("account/two", false);
  expect(native.close).not.toHaveBeenCalled();
  expect(owner.refusal(tab.projectId)).toContain("still closing");
  await act(async () => reply.resolve());
  await until(() => expect(native.close).toHaveBeenCalledOnce());
  expect(native.close).toHaveBeenCalledWith({
    project_id: tab.projectId,
    client_id: clientId,
  });
  const labels = native.push.mock.calls.map((call) => call[0].origin.label);
  expect(labels).toContain("Second");
  expect(Math.max(...native.push.mock.invocationCallOrder)).toBeLessThan(
    at(native.close.mock.invocationCallOrder, 0),
  );
  await until(() => expect(old.doc.isDestroyed).toBe(true));
  expect(native.open).toHaveBeenCalledOnce();
});

test("a failed cleanup close keeps the bounded owner and only an explicit Try again closes it", async () => {
  await fixture();
  native.close.mockRejectedValueOnce(new Error("Finite response unavailable"));
  await render("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  const old = view.project!;
  await render("account/two", false);
  await until(() => expect(native.close).toHaveBeenCalledOnce());
  await until(() => expect(retryButton()).toBeDefined());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(native.close).toHaveBeenCalledOnce();
  expect(old.doc.isDestroyed).toBe(false);
  expect(owner.refusal(tab.projectId)).toContain("still closing");
  await act(async () => retryButton()!.click());
  await until(() => expect(native.close).toHaveBeenCalledTimes(2));
  await until(() => expect(retryButton()).toBeUndefined());
  expect(old.doc.isDestroyed).toBe(true);
});

test("composed navigation settles completed bytes before the existing guard and denies a failed drain", async () => {
  await fixture();
  await render("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  const pageId = view.project!.pages.get(0)!;
  await act(async () => {
    view.editor!.updateNodeWithUndo(pageId, { name: "Saved" }, "Saved");
  });
  let allowed = false;
  await act(async () => {
    allowed = await confirmLeave();
  });
  expect(allowed).toBe(true);
  expect(outerConfirm).toHaveBeenCalledOnce();
  expect(native.push).toHaveBeenCalled();
  expect(native.close).not.toHaveBeenCalled();

  native.push.mockRejectedValue(new Error("Finite response unavailable"));
  await act(async () => {
    view.editor!.updateNodeWithUndo(pageId, { name: "Offline" }, "Offline");
  });
  await act(async () => {
    allowed = await confirmLeave();
  });
  expect(allowed).toBe(false);
  expect(outerConfirm).toHaveBeenCalledOnce();
  await until(() => expect(retryButton()).toBeDefined());
});
