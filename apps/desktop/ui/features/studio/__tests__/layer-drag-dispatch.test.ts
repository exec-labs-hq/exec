// UNRUN parity and behavior CONTROLS for the approved C1 extraction (new export: not a baseline RED).
// Single-file command: npm --prefix apps/desktop exec vitest -- run ui/features/studio/__tests__/layer-drag-dispatch.test.ts
// Prerequisite: model/upstream/layer-drag-dispatch.ts exists. Uses a structural fake of the four graph/editor calls the copied statements make.
import { describe, expect, test, vi } from "vitest";
import type { Editor } from "@exec-studio/core/editor";
import {
  applyLayerDrop,
  type LayerDropInstruction,
  type ValueHandle,
} from "../model/upstream/layer-drag-dispatch.js";

interface FakeNode { id: string; parentId: string | null; childIds: string[]; container: boolean }
function fixture() {
  const nodes = new Map<string, FakeNode>([
    ["page", { id: "page", parentId: null, childIds: ["a", "b", "frame"], container: true }],
    ["a", { id: "a", parentId: "page", childIds: [], container: false }],
    ["b", { id: "b", parentId: "page", childIds: [], container: false }],
    ["frame", { id: "frame", parentId: "page", childIds: ["child"], container: true }],
    ["child", { id: "child", parentId: "frame", childIds: [], container: false }],
  ]);
  const reorder = vi.fn();
  const editor = {
    state: { currentPageId: "page" },
    graph: {
      getNode: (id: string) => nodes.get(id),
      isContainer: (id: string) => nodes.get(id)?.container ?? false,
      isDescendant: (childId: string, ancestorId: string) => {
        for (let current = nodes.get(childId)?.parentId; current; current = nodes.get(current)?.parentId)
          if (current === ancestorId) return true;
        return false;
      },
    },
    reorderChildWithUndo: reorder,
  } as unknown as Editor;
  const handles = () => ({
    draggingId: { value: "a" } as ValueHandle<string | null>,
    instruction: { value: { type: "reorder-above" } } as ValueHandle<LayerDropInstruction | null>,
    instructionTargetId: { value: "b" } as ValueHandle<string | null>,
  });
  return { editor, reorder, handles };
}
const run = (f: ReturnType<typeof fixture>, type: LayerDropInstruction["type"] | null, source = "a", target = "b", onChild?: (id: string) => void) => {
  const h = f.handles();
  applyLayerDrop(f.editor, source, target, type ? { type } : null, h.draggingId, h.instruction, h.instructionTargetId, onChild);
  return h;
};

describe("copied dispatch statements", () => {
  test("reorder-above uses the target index and resets the three handles", () => {
    const f = fixture();
    const h = run(f, "reorder-above");
    expect(f.reorder).toHaveBeenCalledWith("a", "page", 1);
    expect([h.draggingId.value, h.instruction.value, h.instructionTargetId.value]).toEqual([null, null, null]);
  });
  test("reorder-below uses targetIndex + 1", () => {
    const f = fixture();
    run(f, "reorder-below");
    expect(f.reorder).toHaveBeenCalledWith("a", "page", 2);
  });
  test("make-child appends to a container and notifies once", () => {
    const f = fixture();
    const onChild = vi.fn();
    run(f, "make-child", "a", "frame", onChild);
    expect(f.reorder).toHaveBeenCalledWith("a", "frame", 1);
    expect(onChild).toHaveBeenCalledExactlyOnceWith("frame");
  });
  test("make-child on a non-container returns without mutation and leaves the handles untouched", () => {
    const f = fixture();
    const onChild = vi.fn();
    const h = run(f, "make-child", "a", "b", onChild);
    expect(f.reorder).not.toHaveBeenCalled();
    expect(onChild).not.toHaveBeenCalled();
    expect(h.draggingId.value).toBe("a");
  });
  test("blocked, absent instruction and absent ids return untouched; descendant drops are refused", () => {
    const f = fixture();
    expect(run(f, "instruction-blocked").draggingId.value).toBe("a");
    expect(run(f, null).draggingId.value).toBe("a");
    const h = f.handles();
    applyLayerDrop(f.editor, null, "b", { type: "reorder-above" }, h.draggingId, h.instruction, h.instructionTargetId);
    applyLayerDrop(f.editor, "a", undefined, { type: "reorder-above" }, h.draggingId, h.instruction, h.instructionTargetId);
    run(f, "reorder-above", "frame", "child");
    expect(f.reorder).not.toHaveBeenCalled();
  });
  test("an unknown target or parent returns before any mutation", () => {
    const f = fixture();
    run(f, "reorder-above", "a", "missing");
    expect(f.reorder).not.toHaveBeenCalled();
  });
});
