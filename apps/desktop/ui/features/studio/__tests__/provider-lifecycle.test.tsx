import { act, StrictMode, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createCanvasInput } from "@exec-studio/input";
import { createNativeHostFixture } from "./support/native-host-port.js";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { StudioWorkspaceProvider } from "../components/StudioWorkspaceProvider.js";
import { useStudioProject } from "../runtime/useStudioProject.js";
import { useCanvasTabCommands } from "../runtime/useCanvasTabCommands.js";
import {
  useStudioWorkspace,
  type StudioWorkspaceOwner,
} from "../runtime/workspace-context.js";
import type { StudioProjectView } from "../model/project-view.js";
import "./support/warm-session-replica.js";

const native = vi.hoisted(() => ({
  open: vi.fn(),
  close: vi.fn(),
  push: vi.fn(),
}));
const events = vi.hoisted(
  () => new Map<string, Set<(value: unknown) => void>>(),
);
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
  on: async (name: string, callback: (value: unknown) => void) => {
    const callbacks = events.get(name) ?? new Set();
    callbacks.add(callback);
    events.set(name, callbacks);
    return () => {
      callbacks.delete(callback);
    };
  },
}));
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let tab: CanvasWorkspaceTab;
let view: StudioProjectView;
let owner: StudioWorkspaceOwner;
const releasePin = vi.fn();
const errors: unknown[] = [];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function Probe() {
  owner = useStudioWorkspace();
  view = useStudioProject(tab);
  const workspaceTabsRef = useRef({ tabs: [tab], activeId: tab.id });
  useCanvasTabCommands({
    activeThreadId: tab.threadId,
    workspaceTabsRef,
    setWorkspaceTabs: vi.fn(),
    setWorkspaceSplit: vi.fn(),
    setWorkspaceRailVisibility: vi.fn(),
    setRouteDirect: vi.fn(),
    pinCanvas: vi.fn(),
    releaseCanvasPin: releasePin,
    onError: vi.fn(),
  });
  return null;
}
async function until(assertion: () => void) {
  await act(async () => {
    await vi.waitFor(assertion);
  });
}
function emitRetired() {
  for (const callback of [...(events.get("studio://retired") ?? [])])
    callback({});
}
async function fixture() {
  const host = await createNativeHostFixture(); // real bundled Host child over JSON; autosave pause has no UI wire port
  tab = {
    id: "canvas-tab",
    kind: "canvas",
    projectId: host.projectId,
    threadId: "thread",
    slug: "canvas",
    title: "Canvas",
    pageId: null,
  };
  native.open.mockImplementation(
    (args: { client_id: string; state_vector?: string }) =>
      host.open(args.client_id, args.state_vector || undefined),
  );
  native.close.mockResolvedValue({});
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, {
    onUncaughtError: (error) => {
      errors.push(error);
    },
  });
  return host;
}
async function mount(lifetimeKey = "same-user/thread", strict = false) {
  const tree = (
    <StudioWorkspaceProvider
      tabs={[tab]}
      accountKey="same-user"
      lifetimeKey={lifetimeKey}
      onTabChange={vi.fn()}
    >
      <Probe />
    </StudioWorkspaceProvider>
  );
  await act(async () =>
    root!.render(strict ? <StrictMode>{tree}</StrictMode> : tree),
  );
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  events.clear();
  errors.length = 0;
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

test("StrictMode effect replay leaves exactly one usable native-bound replica and listener owner", async () => {
  await fixture();
  await mount("same-user/thread", true);
  await until(() => expect(view.state).toBe("ready"));
  expect(errors).toEqual([]);
  expect(native.open).toHaveBeenCalledOnce();
  expect(view.project!.doc.isDestroyed).toBe(false);
  expect(owner.lookup(tab)!.getSnapshot().editor).toBe(view.editor);
  expect([...events.values()].map((callbacks) => callbacks.size)).toEqual(
    Array(events.size).fill(1),
  );
  let completed!: Promise<void>;
  await act(async () => {
    completed = view.retry();
  });
  await completed;
  expect(view.state).toBe("ready");
  expect(native.open).toHaveBeenCalledTimes(2);
});

test("same-user native retirement releases active input and queued bytes before a fresh lifetime opens", async () => {
  const host = await fixture();
  const accepted = deferred(),
    reply = deferred();
  native.push.mockImplementation(
    async (args: {
      client_id: string;
      update: string;
      origin: { label: string };
    }) => {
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
  await mount();
  await until(() => expect(view.state).toBe("ready"));
  const old = view.project!,
    editor = view.editor!,
    session = owner.lookup(tab)!;
  const pageId = old.pages.get(0)!;
  await act(async () => {
    editor.updateNodeWithUndo(pageId, { name: "Accepted first" }, "First");
    editor.updateNodeWithUndo(pageId, { name: "Queued second" }, "Second");
  });
  await accepted.promise;
  expect(native.push).toHaveBeenCalledOnce();
  const canvas = document.createElement("canvas");
  container!.append(canvas);
  Object.defineProperties(canvas, {
    clientWidth: { value: 1200 },
    clientHeight: { value: 800 },
  });
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 800);
  const captures = new Set<number>();
  Object.assign(canvas, {
    setPointerCapture: (id: number) => captures.add(id),
    hasPointerCapture: (id: number) => captures.has(id),
    releasePointerCapture: (id: number) => captures.delete(id),
  });
  // CanvasInputHooks has no focus option: production folds focus into isEnabled (`canEdit && focused`).
  const input = createCanvasInput(editor, { isEnabled: session.getCanEdit });
  input.attach(canvas);
  const settle = vi.spyOn(input, "settleInteractions");
  const release = vi.fn(() => {
    expect(releasePin).toHaveBeenCalledOnce();
    input.detach();
  });
  session.registerInput(input, release, () => ({ width: 1200, height: 800 }));
  editor.setTool("RECTANGLE");
  for (const [type, x, y] of [
    ["pointerdown", 300, 300],
    ["mousedown", 300, 300],
    ["mousemove", 400, 400],
  ] as const)
    canvas.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), {
        clientX: x,
        clientY: y,
        button: 0,
        buttons: 1,
        pointerId: 1,
        pointerType: "mouse",
      }),
    );
  expect(editor.undo.isBatching).toBe(true);
  await act(async () => emitRetired());
  expect(errors).toEqual([]);
  expect(old.doc.isDestroyed).toBe(true);
  expect(release).toHaveBeenCalledOnce();
  expect(settle).not.toHaveBeenCalled();
  expect(captures.size).toBe(0);
  expect(editor.undo.isBatching).toBe(false);
  expect(view.project).toBeNull();
  expect(view.canEdit).toBe(false);
  await act(async () => reply.resolve());
  expect(native.push).toHaveBeenCalledOnce();
  await mount("same-user/thread/next-native");
  await until(() => expect(view.state).toBe("ready"));
  expect(view.project!.doc).not.toBe(old.doc);
  expect(view.editor!.graph.getNode(pageId)!.name).toBe("Accepted first");
  expect(view.editor!.graph.getChildren(pageId)).toHaveLength(0);
  expect(native.push).toHaveBeenCalledOnce();
});

test("same-user retirement fences an opening replica and its deferred authoritative response", async () => {
  const host = await fixture();
  const opened = deferred(),
    delivery = deferred();
  native.open.mockImplementation(async (args: { client_id: string }) => {
    const result = await host.open(args.client_id);
    opened.resolve();
    await delivery.promise;
    return result;
  });
  await mount();
  await opened.promise;
  const destroy = vi.spyOn(Y.Doc.prototype, "destroy");
  await act(async () => emitRetired());
  expect(errors).toEqual([]);
  expect(destroy).toHaveBeenCalledOnce();
  expect(releasePin).toHaveBeenCalledOnce();
  expect(view.canEdit).toBe(false);
  await act(async () => delivery.resolve());
  expect(view.project).toBeNull();
  expect(view.editor).toBeNull();
  expect(view.state).toBe("failed");
  expect(native.open).toHaveBeenCalledOnce();
  expect(native.push).not.toHaveBeenCalled();
});
