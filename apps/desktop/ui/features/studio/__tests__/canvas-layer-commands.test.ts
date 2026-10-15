import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createEditor, type Editor } from "@exec-studio/core/editor";
import { runLayerShortcut, selectionFlagIsSet, toggleSelectionFlag } from "../runtime/canvas-layer-commands.js";

let editor: Editor;
let ids: string[];
beforeEach(() => {
  editor = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
  const page = editor.state.currentPageId;
  ids = ["A", "B", "C"].map((name, index) => editor.graph.createNode("FRAME", page, { name, x: index * 300, width: 100, height: 100 }).id);
});
afterEach(() => editor.dispose());

const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { cancelable: true, ...init });
  return { handled: runLayerShortcut(event, editor), prevented: event.defaultPrevented };
};
const names = () => editor.graph.getChildren(editor.state.currentPageId).map((node) => node.name);

describe("layer shortcuts", () => {
  test("Cmd+] and Cmd+[ move the selection one layer, Option sends it to the front or back", () => {
    editor.select([ids[1]!]);
    expect(press({ code: "BracketRight", metaKey: true }).handled).toBe(true);
    expect(names()).toEqual(["A", "C", "B"]);
    press({ code: "BracketLeft", metaKey: true });
    expect(names()).toEqual(["A", "B", "C"]);
    press({ code: "BracketRight", metaKey: true, altKey: true });
    press({ code: "BracketLeft", metaKey: true, altKey: true, key: "“" });
    expect(names()).toEqual(["B", "A", "C"]);
  });

  test("Delete and Backspace remove the selection, and Cmd+D duplicates it", () => {
    editor.select([ids[0]!]);
    press({ code: "KeyD", metaKey: true });
    expect(names()).toHaveLength(4);
    editor.select([ids[1]!]);
    expect(press({ code: "Backspace" }).prevented).toBe(true);
    editor.select([ids[2]!]);
    press({ code: "Delete" });
    expect(names()).toHaveLength(2);
  });

  test("Cmd+G groups, Shift+Cmd+G ungroups, Option+Cmd+G frames", () => {
    editor.select([ids[0]!, ids[1]!]);
    press({ code: "KeyG", metaKey: true });
    const [group] = [...editor.state.selectedIds];
    expect(editor.graph.getNode(group!)?.type).toBe("GROUP");
    press({ code: "KeyG", metaKey: true, shiftKey: true });
    expect(names()).toEqual(["A", "B", "C"]);
    editor.select([ids[0]!, ids[1]!]);
    press({ code: "KeyG", metaKey: true, altKey: true, key: "©" });
    expect(editor.graph.getNode([...editor.state.selectedIds][0]!)?.type).toBe("FRAME");
  });

  test("Cmd+A selects every layer, even with nothing selected", () => {
    expect(press({ code: "KeyA", ctrlKey: true }).handled).toBe(true);
    expect(editor.state.selectedIds.size).toBe(3);
  });

  test("Shift+Cmd+L and Shift+Cmd+H lock and hide, each as one undo step", () => {
    editor.select(ids);
    press({ code: "KeyL", metaKey: true, shiftKey: true });
    press({ code: "KeyH", metaKey: true, shiftKey: true });
    expect(ids.map((id) => editor.graph.getNode(id)?.locked)).toEqual([true, true, true]);
    expect(ids.map((id) => editor.graph.getNode(id)?.visible)).toEqual([false, false, false]);
    editor.undoAction();
    editor.undoAction();
    expect(ids.map((id) => editor.graph.getNode(id)?.locked)).toEqual([false, false, false]);
    expect(ids.map((id) => editor.graph.getNode(id)?.visible)).toEqual([true, true, true]);
  });

  test("keys are left alone with no selection, wrong modifiers, or a selected guide", () => {
    expect(press({ code: "Backspace" })).toEqual({ handled: false, prevented: false });
    expect(press({ code: "KeyD", metaKey: true }).handled).toBe(false);
    editor.select([ids[0]!]);
    expect(press({ code: "Backspace", shiftKey: true }).handled).toBe(false);
    expect(press({ code: "KeyD" }).handled).toBe(false);
    expect(press({ code: "KeyD", metaKey: true, shiftKey: true }).handled).toBe(false);
    expect(names()).toHaveLength(3);
    const guideId = editor.addGuide(ids[0]!, "x", 10);
    expect(guideId).toBeTruthy();
    editor.setSelectedGuide({ ownerId: ids[0]!, guideId: guideId! });
    expect(press({ code: "Backspace" }).handled).toBe(false);
    expect(names()).toHaveLength(3);
  });
});

describe("toggleSelectionFlag", () => {
  test("a mixed selection is brought to one state instead of flipping each layer", () => {
    editor.updateNode(ids[0]!, { locked: true });
    editor.select([ids[0]!, ids[1]!]);
    expect(selectionFlagIsSet(editor, "locked")).toBe(false);
    toggleSelectionFlag(editor, "locked");
    expect([ids[0], ids[1]].map((id) => editor.graph.getNode(id!)?.locked)).toEqual([true, true]);
    expect(selectionFlagIsSet(editor, "locked")).toBe(true);
    toggleSelectionFlag(editor, "locked");
    expect([ids[0], ids[1]].map((id) => editor.graph.getNode(id!)?.locked)).toEqual([false, false]);
  });
});
