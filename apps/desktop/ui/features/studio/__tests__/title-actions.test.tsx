import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { SAVE_FAILED, TITLE_ACTION_FAILED, useCanvasTitleActions } from "../runtime/useCanvasTitleActions.js";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";

const api = vi.hoisted(() => ({
  reveal: vi.fn(), copy: vi.fn(), duplicate: vi.fn(), query: vi.fn(), listen: vi.fn(),
}));
vi.mock("../api/files.js", () => ({
  revealCanvas: api.reveal, copyCanvasPath: api.copy, duplicateCanvas: api.duplicate,
  fileOperationResult: api.query, cancelFileOperation: vi.fn(async () => ({})),
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: api.listen }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = { projectId: "cp_one", threadId: "thread-1", slug: "onboarding", title: "Onboarding" } as CanvasWorkspaceTab;
let root: Root;
let container: HTMLDivElement;
let actions: ReturnType<typeof useCanvasTitleActions>;
const order: string[] = [];
const settle = vi.fn(async () => { order.push("settle"); });
const publish = vi.fn(async (): Promise<'saved' | 'needs-name' | 'failed'> => 'saved');

function Probe() {
  actions = useCanvasTitleActions(tab, "client-one", settle, publish);
  return <output>{actions.notice ? `${actions.notice.tone}:${actions.notice.text}` : "idle"}</output>;
}
async function mount() {
  api.listen.mockImplementation(async () => vi.fn());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Probe />));
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  order.length = 0;
  vi.clearAllMocks();
});

test("reveal and copy path send only the thread and slug", async () => {
  await mount();
  api.reveal.mockResolvedValue({});
  api.copy.mockResolvedValue({});
  await act(async () => actions.reveal());
  await act(async () => actions.copyPath());
  expect(api.reveal).toHaveBeenCalledWith({ thread_id: "thread-1", slug: "onboarding" });
  expect(api.copy).toHaveBeenCalledWith({ thread_id: "thread-1", slug: "onboarding" });
  expect(container.textContent).toBe("info:Path copied");
});

test("a native failure shows fixed copy, never the raw error", async () => {
  await mount();
  api.reveal.mockRejectedValue(new Error("raw native failure detail"));
  await act(async () => actions.reveal());
  expect(container.textContent).toBe(`error:${TITLE_ACTION_FAILED}`);
});

test("duplicate settles completed edits first and then names the copy", async () => {
  await mount();
  api.duplicate.mockImplementation(async () => {
    order.push("native");
    return { state: "completed", result: { kind: "duplicate_canvas", projectId: "cp_two", slug: "onboarding-copy", dirLabel: "canvases/onboarding-copy" } };
  });
  await act(async () => actions.duplicate());
  expect(order).toEqual(["settle", "native"]);
  expect(api.duplicate).toHaveBeenCalledWith({ thread_id: "thread-1", project_id: "cp_one", client_id: "client-one", title: "Onboarding copy" });
  expect(container.textContent).toBe("info:Copied to canvases/onboarding-copy");
});

test("save asks the owner to publish this draft, and says nothing more when it works", async () => {
  await mount();
  await act(async () => actions.save());
  expect(publish).toHaveBeenCalledOnce();
  expect(container.textContent).toBe("idle");
});

test("a refused save shows fixed copy and a thrown one never leaks its message", async () => {
  await mount();
  publish.mockResolvedValueOnce('failed');
  await act(async () => actions.save());
  expect(container.textContent).toBe(`error:${SAVE_FAILED}`);
  publish.mockRejectedValueOnce(new Error("raw native failure detail"));
  await act(async () => actions.save());
  expect(container.textContent).toBe(`error:${SAVE_FAILED}`);
});
