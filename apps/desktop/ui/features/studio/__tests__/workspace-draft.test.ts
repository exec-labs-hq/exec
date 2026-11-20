import { beforeEach, expect, test, vi } from "vitest";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { createDraftLifecycle, SAVING_COPY } from "../runtime/workspace-draft.js";

const native = vi.hoisted(() => ({ publish: vi.fn(), discard: vi.fn() }));
vi.mock("../../../platform/tauri/studio/projects.js", () => ({
  studioProjectPublishDraft: native.publish,
  studioProjectDiscardDraft: native.discard,
}));

const draft: CanvasWorkspaceTab = {
  id: "tab-1", kind: "canvas", title: "Untitled canvas", projectId: "cp_1", slug: "untitled-canvas",
  threadId: "thread", pageId: null, draft: true,
};
const saved: CanvasWorkspaceTab = { ...draft, id: "tab-2", projectId: "cp_2", draft: undefined };

const calls: string[] = [];
function setup(tabs: CanvasWorkspaceTab[] = [draft, saved], closes: () => Promise<boolean> = async () => true) {
  const ports = {
    getTab: (id: string) => tabs.find((tab) => tab.id === id),
    closeTab: vi.fn(async () => { calls.push("close"); return closes(); }),
    discardTab: vi.fn(async () => { calls.push("discard-close"); return true; }),
    onTabChange: vi.fn(() => { calls.push("retarget"); }),
    notify: vi.fn(() => { calls.push("notify"); }),
    isRetired: () => false,
  };
  return { ports, lifecycle: createDraftLifecycle(ports) };
}
beforeEach(() => { calls.length = 0; native.publish.mockReset(); native.discard.mockReset(); });

test("saving closes the canvas, publishes the closed draft, retargets the same tab, then lets the pane reopen", async () => {
  native.publish.mockImplementation(async () => { calls.push("publish"); return { slug: "landing", dirLabel: "canvases/landing" }; });
  const { ports, lifecycle } = setup();
  expect(await lifecycle.publish("tab-1")).toBe(true);
  expect(calls).toEqual(["close", "publish", "retarget", "notify"]);
  expect(native.publish).toHaveBeenCalledWith({ thread_id: "thread", project_id: "cp_1", slug: "untitled-canvas" });
  expect(ports.onTabChange).toHaveBeenCalledWith({ tabId: "tab-1", slug: "landing", draft: false });
  expect(lifecycle.reopenCount("cp_1")).toBe(1);
});

test("while a save runs the pane may not reopen the canvas, and a second save does not start", async () => {
  let release!: (value: { slug: string; dirLabel: string }) => void;
  native.publish.mockReturnValue(new Promise((done) => { release = done; }));
  const { lifecycle } = setup();
  const first = lifecycle.publish("tab-1");
  await Promise.resolve();
  expect(lifecycle.isSealed("cp_1")).toBe(true);
  expect(SAVING_COPY).toMatch(/saving/i);
  expect(await lifecycle.publish("tab-1")).toBe(false);
  release({ slug: "landing", dirLabel: "canvases/landing" });
  expect(await first).toBe(true);
  expect(lifecycle.isSealed("cp_1")).toBe(false);
});

test("a failed publish keeps the draft as it was and lets the pane reopen it", async () => {
  native.publish.mockRejectedValue(new Error("busy"));
  const { ports, lifecycle } = setup();
  expect(await lifecycle.publish("tab-1")).toBe(false);
  expect(ports.onTabChange).not.toHaveBeenCalled();
  expect(lifecycle.isSealed("cp_1")).toBe(false);
  expect(lifecycle.reopenCount("cp_1")).toBe(1);
});

test("a canvas that could not be closed is never published", async () => {
  const { lifecycle } = setup([draft], async () => false);
  expect(await lifecycle.publish("tab-1")).toBe(false);
  expect(native.publish).not.toHaveBeenCalled();
  expect(lifecycle.isSealed("cp_1")).toBe(false);
});

test("only a draft can be saved or discarded", async () => {
  const { lifecycle } = setup();
  expect(await lifecycle.publish("tab-2")).toBe(false);
  expect(await lifecycle.discard("tab-2")).toBe(false);
  expect(await lifecycle.publish("missing")).toBe(false);
  expect(native.publish).not.toHaveBeenCalled();
  expect(native.discard).not.toHaveBeenCalled();
});

test("discarding removes the closed draft and does not ask the pane to reopen it", async () => {
  native.discard.mockResolvedValue({});
  const { ports, lifecycle } = setup();
  expect(await lifecycle.discard("tab-1")).toBe(true);
  expect(ports.closeTab).not.toHaveBeenCalled();
  expect(ports.discardTab).toHaveBeenCalledOnce();
  expect(native.discard).toHaveBeenCalledWith({ thread_id: "thread", project_id: "cp_1", slug: "untitled-canvas" });
  expect(lifecycle.reopenCount("cp_1")).toBe(0);
  expect(lifecycle.isSealed("cp_1")).toBe(false);
});

test("save on close publishes explicitly without readmitting the canvas", async () => {
  native.publish.mockResolvedValue({ slug: "landing", dirLabel: "canvases/landing" });
  const { lifecycle } = setup();
  expect(await lifecycle.publish("tab-1", { reopen: false })).toBe(true);
  expect(native.publish).toHaveBeenCalledOnce();
  expect(lifecycle.reopenCount("cp_1")).toBe(0);
});

test("ignore is labelled Closing while the draft deletion is pending", async () => {
  let finish!: () => void;
  native.discard.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  const { lifecycle } = setup();
  const closing = lifecycle.discard("tab-1");
  await Promise.resolve();
  expect(lifecycle.refusal("cp_1")).toBe("Closing this canvas. One moment.");
  finish();
  expect(await closing).toBe(true);
});

test("a retired owner starts nothing", async () => {
  const { ports } = setup();
  const lifecycle = createDraftLifecycle({ ...ports, isRetired: () => true });
  expect(await lifecycle.publish("tab-1")).toBe(false);
  expect(ports.closeTab).not.toHaveBeenCalled();
});

test("keeping a draft closes the canvas and leaves its folder alone", async () => {
  const { ports, lifecycle } = setup();
  expect(await lifecycle.keep("tab-1")).toBe(true);
  expect(ports.closeTab).toHaveBeenCalledOnce();
  expect(ports.discardTab).not.toHaveBeenCalled();
  expect(native.discard).not.toHaveBeenCalled();
  expect(native.publish).not.toHaveBeenCalled();
  expect(ports.onTabChange).not.toHaveBeenCalled();
  expect(lifecycle.isSealed("cp_1")).toBe(false);
});

test("a draft that cannot be closed is not kept, and a saved canvas is never handled as a draft", async () => {
  const failing = setup([draft, saved], async () => false);
  expect(await failing.lifecycle.keep("tab-1")).toBe(false);
  expect(await setup().lifecycle.keep("tab-2")).toBe(false);
});

test("an empty Canvas close flushes before a conditional discard and reopens if content arrived", async () => {
  native.discard.mockRejectedValue({ code: 'conflict' });
  const { lifecycle, ports } = setup([draft]);
  const close = lifecycle.discard(draft.id, true);
  expect(lifecycle.refusal(draft.projectId)).toBe('Closing this canvas. One moment.');
  expect(await close).toBe(false);
  expect(ports.closeTab).toHaveBeenCalledOnce();
  expect(ports.discardTab).not.toHaveBeenCalled();
  expect(native.discard).toHaveBeenCalledWith({
    thread_id: draft.threadId, project_id: draft.projectId, slug: draft.slug, only_if_empty: true,
  });
  expect(lifecycle.reopenCount(draft.projectId)).toBe(1);
});
