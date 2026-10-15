import * as Y from "yjs";
import { expect, test, vi } from "vitest";

const native = vi.hoisted(() => ({ paste: vi.fn() }));
vi.mock("../../../platform/tauri/studio/clipboard.js", () => ({ studioClipboardPaste: native.paste, studioClipboardCopy: vi.fn() }));

import { createClipboardPaste } from "../runtime/session-clipboard.js";
import { encode } from "../runtime/project-bytes.js";

const history = { revision: 3, canUndo: true, canRedo: false, undoLabel: "Paste", redoLabel: null };
const identity = { project_id: "cp_1", client_id: "c" };
/** The real mutate contract: invoke with a vector, apply the reply's update and history. */
function fakeNative(applied: { updates: string[]; histories: unknown[] }, available = true) {
  return {
    mutate: vi.fn(async (invoke: (vector: string) => Promise<{ update: string; history: unknown }>) => {
      if (!available) return undefined;
      const result = await invoke("VECTOR");
      applied.updates.push(result.update);
      applied.histories.push(result.history);
      return result;
    }),
  };
}

test("a scene paste forwards the vector and point and applies the authoritative reply", async () => {
  const applied = { updates: [] as string[], histories: [] as unknown[] };
  native.paste.mockResolvedValueOnce({ kind: "scene", nodeIds: ["1:2"], update: "UPDATE", history });
  const paste = createClipboardPaste(fakeNative(applied) as never, identity, () => history);
  expect(await paste({ x: 1, y: 2 })).toBe("scene");
  expect(native.paste).toHaveBeenCalledWith({ ...identity, state_vector: "VECTOR", at: { x: 1, y: 2 } });
  expect(applied.updates).toEqual(["UPDATE"]);
});

test("an image or empty pasteboard applies a no-change update so nothing in the replica moves", async () => {
  const none = encode(Y.encodeStateAsUpdate(new Y.Doc()));
  for (const kind of ["image", "none"] as const) {
    const applied = { updates: [] as string[], histories: [] as unknown[] };
    native.paste.mockResolvedValueOnce({ kind });
    const paste = createClipboardPaste(fakeNative(applied) as never, identity, () => history);
    expect(await paste()).toBe(kind);
    expect(native.paste).toHaveBeenLastCalledWith({ ...identity, state_vector: "VECTOR" });
    expect(applied.updates).toEqual([none]);
    expect(applied.histories).toEqual([history]);
  }
});

test("retryable refusals stay benign; host loss still reaches the session's recovery", async () => {
  for (const code of ["too_large", "invalid_arguments", "conflict", "busy"]) {
    const applied = { updates: [] as string[], histories: [] as unknown[] };
    native.paste.mockRejectedValueOnce({ code, message: "x", retryable: false });
    const paste = createClipboardPaste(fakeNative(applied) as never, identity, () => history);
    expect(await paste(), code).toBe("refused");
    expect(applied.histories).toEqual([history]);
  }
  for (const code of ["unavailable", "timeout", "not_found", "host_unresponsive"]) {
    native.paste.mockRejectedValueOnce({ code, message: "x", retryable: true });
    const paste = createClipboardPaste(fakeNative({ updates: [], histories: [] }) as never, identity, () => history);
    await expect(paste(), code).rejects.toMatchObject({ code });
  }
});

test("a session that cannot take a native command refuses without calling it", async () => {
  native.paste.mockClear();
  const paste = createClipboardPaste(fakeNative({ updates: [], histories: [] }, false) as never, identity, () => history);
  expect(await paste()).toBe("refused");
  expect(native.paste).not.toHaveBeenCalled();
});
