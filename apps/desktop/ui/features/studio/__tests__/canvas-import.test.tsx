import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { IMPORT_FAILED, useCanvasImport } from "../runtime/useCanvasImport.js";
import type { StudioFileOperationStatus } from "../model/file-operation.js";
import type { StudioProjectView } from "../model/project-view.js";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";

const native = vi.hoisted(() => ({
  start: vi.fn(),
  query: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("../../../platform/tauri/studio/media.js", () => ({ studioMediaImport: native.start }));
vi.mock("../api/files.js", () => ({
  fileOperationResult: native.query,
  cancelFileOperation: vi.fn(async () => ({})),
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: native.listen }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = { projectId: "cp_project" } as CanvasWorkspaceTab;
const view = { clientId: "client-one" } as StudioProjectView;
let root: Root;
let container: HTMLDivElement;
let owner: ReturnType<typeof useCanvasImport>;
let deliver: (event: { projectId: string; operationToken: string; status: StudioFileOperationStatus }) => void;
const order: string[] = [];
const session = {
  settle: vi.fn(async () => { order.push("settle"); }),
  getCanEdit: vi.fn(() => true),
  isCurrent: vi.fn(() => true),
};

function Probe() {
  owner = useCanvasImport(tab, view, () => session);
  return <output>{owner.importError ?? "idle"}</output>;
}
async function mount() {
  native.listen.mockImplementation(async (_name, cb) => { deliver = cb; return vi.fn(); });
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
  session.getCanEdit.mockReturnValue(true);
  session.isCurrent.mockReturnValue(true);
});

test("completed edits settle before the native dialog starts, and no path is supplied", async () => {
  await mount();
  native.start.mockImplementation(async () => { order.push("native"); return { state: "pending", operationToken: "token" }; });
  native.query.mockResolvedValue({ state: "pending" });
  await act(async () => owner.importMedia());
  expect(order).toEqual(["settle", "native"]);
  expect(native.start).toHaveBeenCalledWith({ project_id: "cp_project", client_id: "client-one", source: "dialog" });
});

test("a clipboard import passes the scene point", async () => {
  await mount();
  native.start.mockResolvedValue({ state: "completed", result: { kind: "import", hashes: [], nodeIds: [] } });
  await act(async () => owner.importMedia({ source: "clipboard", at: { x: 4, y: 8 } }));
  expect(native.start).toHaveBeenCalledWith({ project_id: "cp_project", client_id: "client-one", source: "clipboard", at: { x: 4, y: 8 } });
});

test("a Finder drop passes only its native capability and the scene point", async () => {
  await mount();
  native.start.mockResolvedValue({ state: "completed", result: { kind: "import", hashes: [], nodeIds: [] } });
  await act(async () => owner.importMedia({ source: "drop", dropToken: "drop-capability", at: { x: 1, y: 2 } }));
  expect(native.start).toHaveBeenCalledWith({
    project_id: "cp_project", client_id: "client-one", source: "drop", drop_token: "drop-capability", at: { x: 1, y: 2 },
  });
});

test("a refused import is reported as fixed copy even without a toolbar click", async () => {
  await mount();
  session.getCanEdit.mockReturnValue(false);
  await act(async () => { await owner.importMedia({ source: "drop", dropToken: "x", at: { x: 0, y: 0 } }).catch(() => undefined); });
  expect(container.textContent).toBe(IMPORT_FAILED);
});

test("a read-only session refuses before any native effect", async () => {
  await mount();
  session.getCanEdit.mockReturnValue(false);
  await expect(act(async () => owner.importMedia())).rejects.toThrow("cannot be edited");
  expect(native.start).not.toHaveBeenCalled();
});

test("a session replaced while settling refuses before any native effect", async () => {
  await mount();
  session.settle.mockImplementationOnce(async () => { session.isCurrent.mockReturnValue(false); });
  await expect(act(async () => owner.importMedia())).rejects.toThrow("changed");
  expect(native.start).not.toHaveBeenCalled();
});

test("a terminal native failure shows only fixed copy", async () => {
  await mount();
  native.start.mockResolvedValue({ state: "pending", operationToken: "token" });
  native.query.mockResolvedValue({ state: "pending" });
  await act(async () => owner.importMedia());
  await act(async () => deliver({
    projectId: "cp_project", operationToken: "token",
    status: { state: "failed", error: { code: "x", message: "/private/raw path", retryable: true } },
  }));
  expect(container.textContent).toBe(IMPORT_FAILED);
});
