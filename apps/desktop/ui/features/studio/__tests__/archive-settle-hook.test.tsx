// Owning provider/owner coverage of the RECORDED settleCanvasThreads port (contracts 11.2/11.3) over the real bundled Host
// child (native JSON). The destructive hook is composed EXACTLY as the Console does (useConsoleDocumentRuntime): document
// settlement first, then `&& workspaceCommands.settleCanvasThreads(ids)`; there is no optional/fallback settle here.
// Document-first ordering and short-circuit are owned by the Console guard file and are not duplicated.
//
// REAL pieces: useDestructiveWorkspaceActions (production hook), StudioWorkspaceProvider, session, queue, owner map,
// useCanvasTabCommands, and a disposable real Host child (disposed by the helper's own afterEach owner).
// MOCKED finite edges only: studio platform commands, archive/delete platform calls and runOperation. No destructive work happens.
// The historical autosave pause has no UI wire port; durable restart and failed-save checks live in native-host-port.test.ts.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createNativeHostFixture } from "./support/native-host-port.js";
import "./support/warm-session-replica.js";
import { useDestructiveWorkspaceActions } from "../../projects/public.js";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { StudioWorkspaceProvider } from "../components/StudioWorkspaceProvider.js";
import type { StudioProjectView } from "../model/project-view.js";
import { useCanvasTabCommands } from "../runtime/useCanvasTabCommands.js";
import { useStudioProject } from "../runtime/useStudioProject.js";
import { useStudioWorkspace } from "../runtime/workspace-context.js";

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn() }));
const dest = vi.hoisted(() => ({ archive: vi.fn(), remove: vi.fn() }));
const documents = vi.hoisted(() => ({ settle: vi.fn(async (_ids: ReadonlySet<string>) => true) }));
vi.mock("../../../platform/tauri/studio/projects.js", () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close, studioProjectEdit: vi.fn(),
  studioProjectCreate: vi.fn(), studioProjectList: vi.fn(), studioProjectResolveConflict: vi.fn(),
}));
vi.mock("../../../platform/tauri/studio/sync.js", () => ({
  studioSyncPush: native.push, studioUndo: vi.fn(), studioRedo: vi.fn(),
  studioViewportReport: vi.fn(), studioSelectionReport: vi.fn(),
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: async () => () => {} }));
vi.mock("../../../platform/tauri/projects/starts.js", () => ({ startArchiveThreadWorktree: dest.archive }));
vi.mock("../../../platform/tauri/projects/workspace.js", () => ({ deleteRepository: dest.remove }));

let root: Root;
let container: HTMLDivElement;
let tab: CanvasWorkspaceTab;
let view: StudioProjectView;
let actions: ReturnType<typeof useDestructiveWorkspaceActions>;
const flowErrors = vi.fn();
const activeThread = { current: "thread-one" as string | null };

function Actions() {
  const commands = useCanvasTabCommands({
    activeThreadId: activeThread.current, workspaceTabsRef: { current: { tabs: [tab], activeId: tab.id } },
    setWorkspaceTabs: vi.fn(), setWorkspaceSplit: vi.fn(), setWorkspaceRailVisibility: vi.fn(),
    setRouteDirect: vi.fn(), pinCanvas: vi.fn(), releaseCanvasPin: vi.fn(), onError: vi.fn(),
  });
  actions = useDestructiveWorkspaceActions({
    document: { settleForThreads: async (ids) => (await documents.settle(ids)) && commands.settleCanvasThreads(ids) },
    feedback: { setRepositoryFlowError: flowErrors },
    navigation: { goHomeForNewWork: vi.fn() },
    operations: { runOperation: async (accepted) => accepted as never },
    terminal: { closeThread: vi.fn(async () => {}), suspendThread: vi.fn(() => vi.fn()) },
    voice: { release: vi.fn(async () => {}), unbindConversation: vi.fn(async () => {}) },
    workspace: {
      activeThreadId: activeThread.current,
      activeThreadIdRef: { current: activeThread.current },
      setActiveThreadId: vi.fn(), setTabs: vi.fn(), setValue: vi.fn(),
      tabs: { tabs: [tab], activeId: tab.id },
      tabsByThreadRef: { current: {} }, tabsRef: { current: { tabs: [tab], activeId: tab.id } },
      value: {
        repositories: [{ id: "repo" }],
        threads: [{ id: "thread-one", repositoryId: "repo" }, { id: "thread-two", repositoryId: "repo" }],
      } as never,
    },
  });
  return null;
}
let owner: ReturnType<typeof useStudioWorkspace>;
function Pane() {
  owner = useStudioWorkspace();
  view = useStudioProject(tab);
  owner.lookup(tab); // like CanvasView, a pane reads the owner for its session on EVERY render; admission itself is the hook's effect
  return null;
}
const render = (lifetime: string, showPane: boolean) =>
  act(async () => root.render(
    <StudioWorkspaceProvider tabs={showPane ? [tab] : []} accountKey="account" lifetimeKey={lifetime} onTabChange={vi.fn()}>
      <Actions />
      {showPane && <Pane />}
    </StudioWorkspaceProvider>,
  ));
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion); });
const retryButton = () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Try again");
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => { resolve = yes; });
  return { promise, resolve };
}
const order = (mock: { mock: { invocationCallOrder: number[] } }) => mock.mock.invocationCallOrder;

async function fixture() {
  const host = await createNativeHostFixture();
  tab = { id: "canvas-tab", kind: "canvas", projectId: host.projectId, threadId: "thread-one",
    slug: "canvas", title: "Canvas", pageId: null };
  native.open.mockImplementation((args: { client_id: string; state_vector?: string }) =>
    host.open(args.client_id, args.state_vector || undefined));
  native.push.mockImplementation((args: { client_id: string; update: string; origin: { label: string } }) =>
    host.call("sync.push", { clientId: args.client_id, update: args.update,
      origin: { actor: "person:test", label: args.origin.label } }));
  native.close.mockResolvedValue({});
  dest.archive.mockResolvedValue({});
  dest.remove.mockResolvedValue({});
  return host;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  activeThread.current = "thread-one";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

test("archiving the active thread drains admitted bytes and closes the native client before the archive call", async () => {
  const host = await fixture();
  const accepted = deferred();
  const reply = deferred();
  native.push.mockImplementationOnce(async (args: { client_id: string; update: string; origin: { label: string } }) => {
    const result = await host.call("sync.push", { clientId: args.client_id, update: args.update,
      origin: { actor: "person:test", label: args.origin.label } });
    accepted.resolve();
    await reply.promise;
    return result;
  });
  await render("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  const pageId = view.project!.pages.get(0)!;
  await act(async () => { view.editor!.updateNodeWithUndo(pageId, { name: "Queued" }, "Queued"); });
  await accepted.promise;
  let archived!: Promise<void>;
  await act(async () => { archived = actions.archiveThread("thread-one"); });
  expect(dest.archive).not.toHaveBeenCalled();
  expect(native.close).not.toHaveBeenCalled();
  await act(async () => reply.resolve());
  await act(async () => { await archived; });
  expect(native.close).toHaveBeenCalledOnce();
  expect(dest.archive).toHaveBeenCalledOnce();
  expect(Math.max(...order(native.push))).toBeLessThan(order(native.close)[0]!);
  expect(order(native.close)[0]!).toBeLessThan(order(dest.archive)[0]!);
  expect(flowErrors).not.toHaveBeenCalled();
});

test("a non-active doomed thread's delayed cleanup close is awaited once before archive", async () => {
  await fixture();
  const closing = deferred();
  native.close.mockReturnValue(closing.promise);
  await render("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  await render("account/two", false); // thread-one's canvas moves into the paused cleanup lane
  activeThread.current = "thread-two";
  await until(() => expect(native.close).toHaveBeenCalledOnce());
  let archived!: Promise<void>;
  await act(async () => { archived = actions.archiveThread("thread-one"); });
  expect(dest.archive).not.toHaveBeenCalled();
  await act(async () => closing.resolve());
  await act(async () => { await archived; });
  expect(dest.archive).toHaveBeenCalledOnce();
  expect(native.close).toHaveBeenCalledOnce(); // single flight, never a second client close
  // The matching CLEANUP entry is retained closed too: nothing can reopen the doomed directory during the archive delay.
  expect(owner.refusal(tab.projectId)).toContain("Close its tab and open it again");
  expect(native.open).toHaveBeenCalledOnce();
  await act(async () => { await actions.archiveThread("thread-one"); });
  expect(native.close).toHaveBeenCalledOnce();      // repeated settlement of the closed entry
});

test("a failed cleanup lane denies removal, keeps manual recovery and allows archive after a successful retry", async () => {
  await fixture();
  native.close.mockRejectedValue(new Error("Finite response unavailable"));
  await render("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  await render("account/two", false);
  activeThread.current = "thread-two";
  await until(() => expect(retryButton()).toBeDefined());
  await act(async () => { await actions.archiveThread("thread-one"); });
  expect(dest.archive).not.toHaveBeenCalled();
  expect(flowErrors).toHaveBeenCalled();
  expect(retryButton()).toBeDefined();
  native.close.mockResolvedValue({});
  await act(async () => retryButton()!.click());
  await until(() => expect(retryButton()).toBeUndefined());
  // The doomed entry was retained: after the manual retry it is CLOSED (notice carries the reopen instruction, no button).
  expect(owner.refusal(tab.projectId)).toContain("Close its tab and open it again");
  await act(async () => { await actions.archiveThread("thread-one"); });
  expect(dest.archive).toHaveBeenCalledOnce();
});

test("a still-rendered pane cannot reopen the doomed directory while settlement is pending or after it closed; repeated settlement is a no-op", async () => {
  await fixture();
  const closing = deferred();
  native.close.mockReturnValue(closing.promise);
  await render("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  let archived!: Promise<void>;
  await act(async () => { archived = actions.archiveThread("thread-one"); });
  await until(() => expect(native.close).toHaveBeenCalledOnce());
  await render("account/one", true);               // pane re-renders while the close is unresolved
  expect(native.open).toHaveBeenCalledOnce();
  expect(view.canEdit).toBe(false);
  await act(async () => closing.resolve());
  await act(async () => { await archived; });
  await render("account/one", true);               // and again after the confirmed close
  expect(native.open).toHaveBeenCalledOnce();
  expect(owner.refusal(tab.projectId)).toContain("Close its tab and open it again");
  await act(async () => { await actions.archiveThread("thread-one"); });
  expect(native.close).toHaveBeenCalledOnce();      // closed entry: repeated settlement succeeds without another close
  expect(dest.archive).toHaveBeenCalledTimes(2);
});

test("deleting the repository uses the same port and never calls delete while a close fails", async () => {
  await fixture();
  native.close.mockRejectedValue(new Error("Finite response unavailable"));
  await render("account/one", true);
  await until(() => expect(view.state).toBe("ready"));
  await act(async () => { await actions.deleteProject("repo"); });
  expect(dest.remove).not.toHaveBeenCalled();
  expect(flowErrors).toHaveBeenCalled();
  native.close.mockResolvedValue({});
  await act(async () => { await actions.deleteProject("repo"); });
  expect(dest.remove).toHaveBeenCalledOnce();
});
