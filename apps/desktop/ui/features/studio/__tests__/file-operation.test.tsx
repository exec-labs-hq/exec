import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { useCanvasFileOperation } from "../runtime/useCanvasFileOperation.js";
import type { StudioFileOperationStatus } from "../model/file-operation.js";
const calls = vi.hoisted(() => ({
  query: vi.fn(),
  cancel: vi.fn(async () => ({})),
  listen: vi.fn(),
}));
vi.mock("../api/files.js", () => ({
  fileOperationResult: calls.query,
  cancelFileOperation: calls.cancel,
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: calls.listen }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let owner: ReturnType<typeof useCanvasFileOperation>;
let deliver: (event: {
  projectId: string;
  operationToken: string;
  status: StudioFileOperationStatus;
}) => void;
const stop = vi.fn();
function Probe() {
  owner = useCanvasFileOperation("project-one");
  return <output>{owner.status?.state ?? "idle"}</output>;
}
async function mount(failure?: Error) {
  calls.listen.mockImplementation(async (_name, cb) => {
    if (failure) throw failure;
    deliver = cb;
    return stop;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Probe />));
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  vi.clearAllMocks();
});

test("subscribes before dispatch and only native terminal completion counts as success", async () => {
  await mount();
  calls.query.mockResolvedValue({ state: "pending" });
  const effect = vi.fn(async () => ({
    state: "pending" as const,
    operationToken: "owned",
  }));
  await act(async () => owner.start(effect));
  expect(calls.listen).toHaveBeenCalledWith(
    "studio://file-operation",
    expect.any(Function),
  );
  expect(container.textContent).toBe("pending");
  await act(async () =>
    deliver({
      projectId: "project-other",
      operationToken: "owned",
      status: {
        state: "completed",
        result: { kind: "export_png", savedPathLabel: "image.png" },
      },
    }),
  );
  expect(container.textContent).toBe("pending");
  await act(async () =>
    deliver({
      projectId: "project-one",
      operationToken: "owned",
      status: {
        state: "completed",
        result: { kind: "export_png", savedPathLabel: "image.png" },
      },
    }),
  );
  expect(container.textContent).toBe("completed");
});
test("terminal event wins a later pending query and a same-turn duplicate cannot replace the token", async () => {
  await mount();
  const query = deferred<StudioFileOperationStatus>();
  calls.query.mockReturnValue(query.promise);
  let running!: Promise<void>;
  const effect = vi.fn(async () => ({
    state: "pending" as const,
    operationToken: "owned",
  }));
  await act(async () => {
    running = owner.start(effect);
    await Promise.resolve();
    await Promise.resolve();
  });
  const other = vi.fn(async () => ({
    state: "completed" as const,
    result: { kind: "export_png" as const, savedPathLabel: "other.png" },
  }));
  await expect(owner.start(other)).rejects.toThrow("Finish");
  expect(other).not.toHaveBeenCalled();
  await act(async () =>
    deliver({
      projectId: "project-one",
      operationToken: "owned",
      status: { state: "cancelled" },
    }),
  );
  expect(container.textContent).toBe("cancelled");
  await act(async () => {
    query.resolve({ state: "pending" });
    await running;
  });
  expect(container.textContent).toBe("cancelled");
});
test("query closes completion-before-start race without requiring an event to be replayed", async () => {
  await mount();
  calls.query.mockResolvedValue({
    state: "completed",
    result: {
      kind: "duplicate_canvas",
      projectId: "copy",
      slug: "copy",
      dirLabel: "canvases/copy",
    },
  });
  await act(async () =>
    owner.start(async () => ({ state: "pending", operationToken: "owned" })),
  );
  expect(container.textContent).toBe("completed");
  expect(calls.query).toHaveBeenCalledWith("owned");
});
test("unmount cancels only its owned pending token and fences a delayed ready reply", async () => {
  await mount();
  const ready = deferred<{ state: "pending"; operationToken: string }>();
  let running!: Promise<void>;
  await act(async () => {
    running = owner.start(() => ready.promise);
    await Promise.resolve();
  });
  await act(async () => root.unmount());
  root = null!;
  await act(async () => {
    ready.resolve({ state: "pending", operationToken: "owned" });
    await running;
  });
  expect(stop).toHaveBeenCalledOnce();
  expect(calls.cancel).toHaveBeenCalledWith("owned");
  expect(calls.query).not.toHaveBeenCalled();
});

test("failed event subscription is handled immediately and refuses dispatch", async () => {
  const failure = new Error("Event subscription unavailable");
  await mount(failure);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const effect = vi.fn(async () => ({
    state: "pending" as const,
    operationToken: "owned",
  }));
  await act(async () => {
    await expect(owner.start(effect)).rejects.toBe(failure);
  });
  expect(effect).not.toHaveBeenCalled();
  expect(container.textContent).toBe("failed");
});

test.each([false, true])("a delayed query failure cannot replace terminal or later action status: later start %s", async (laterStart) => {
  await mount();
  const query = deferred<StudioFileOperationStatus>();
  calls.query.mockReset().mockReturnValueOnce(query.promise).mockResolvedValueOnce({ state: "pending" });
  let settled!: Promise<void | unknown>;
  await act(async () => {
    settled = owner.start(async () => ({ state: "pending", operationToken: "first" })).catch(reason => reason);
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => deliver({ projectId: "project-one", operationToken: "first", status: { state: "cancelled" } }));
  expect(container.textContent).toBe("cancelled");
  if (laterStart) await act(async () => owner.start(async () => ({ state: "pending", operationToken: "second" })));
  await act(async () => { query.reject(new Error("Delayed result lookup failed")); await settled; });
  expect(container.textContent).toBe(laterStart ? "pending" : "cancelled");
  if (laterStart) {
    const third = vi.fn(async () => ({ state: "pending" as const, operationToken: "third" }));
    await expect(owner.start(third)).rejects.toThrow("Finish");
    expect(third).not.toHaveBeenCalled();
  }
});
