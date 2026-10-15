import { useEffect, useRef, useState } from "react";
import type { Editor } from "@exec-studio/core/editor";
import type { NodePreview } from "@exec-studio/core/editor/node-preview";
import {
  layoutSizing,
  layoutSizingOptions,
  layoutSizingUpdates,
  type LayoutSizing,
  type SceneNode,
} from "@exec-studio/scene-graph";
import {
  evaluateNumberExpression,
  stepNumberValue,
} from "@exec-studio/input/controls/number-expression/evaluate";
import type { FieldModel } from "../model/field-model.js";
import { selectedNodes } from "../model/selection.js";
export type AxisSizing = LayoutSizing | "MIXED";
export interface SizeField extends FieldModel {
  sizing: AxisSizing;
  options: LayoutSizing[];
  setSizing: (value: LayoutSizing) => void;
}
type Axis = "width" | "height";
/**
 * Width/height draft with Fixed/Hug/Fill. Typing a size on a hug/fill axis first sets that
 * axis fixed through the copied `layoutSizingUpdates`, in the SAME preview, so the whole edit
 * is one undo step. Sizing changes are one recorded batch. Edit authority is read
 * synchronously at every handler.
 */
export function useSizeField(
  editor: Editor,
  axis: Axis,
  getCanEdit: () => boolean,
): SizeField {
  const direction = axis === "width" ? "HORIZONTAL" : "VERTICAL";
  const nodes = selectedNodes(editor);
  const identity = nodes.map((node) => node.id).join("\0");
  const values = nodes.map((node) => node[axis]);
  const mixed = values.some((value) => value !== values[0]);
  const value = values[0] ?? 0;
  const modes = nodes.map((node) => layoutSizing(editor.graph, node, direction));
  const sizing: AxisSizing =
    modes.length === 0 || modes.some((mode) => mode !== modes[0])
      ? "MIXED"
      : (modes[0] ?? "FIXED");
  const options = (["FIXED", "HUG", "FILL"] as const).filter(
    (option) =>
      nodes.length > 0 &&
      nodes.every((node) => layoutSizingOptions(editor.graph, node).includes(option)),
  );
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const active = useRef<{
    preview: NodePreview;
    ids: string[];
    patches: Map<string, Partial<SceneNode>>;
    current: number;
    mixed: boolean;
  } | null>(null);
  const latest = useRef(getCanEdit);
  latest.current = getCanEdit;
  const cancel = () => {
    active.current?.preview.cancel();
    active.current = null;
    setDraft(null);
    setInvalid(false);
  };
  const begin = () => {
    if (!latest.current()) return null;
    if (active.current && !active.current.preview.closed) return active.current;
    const target = {
      preview: editor.beginNodePreview(`Set ${axis}`),
      ids: nodes.map((node) => node.id),
      patches: new Map(
        nodes.map((node) => [
          node.id,
          layoutSizingUpdates(editor.graph, node, direction, "FIXED"),
        ]),
      ),
      current: value,
      mixed,
    };
    active.current = target;
    return target;
  };
  const change = (text: string) => {
    if (!latest.current()) {
      cancel();
      return;
    }
    setDraft(text);
    const target = begin();
    if (!target) return;
    const parsed = evaluateNumberExpression(text, {
      current: target.current,
      mixed: target.mixed,
    });
    if (!parsed.ok || parsed.value <= 0) {
      target.preview.cancel();
      active.current = null;
      setInvalid(true);
      return;
    }
    setInvalid(false);
    for (const id of target.ids)
      target.preview.update(id, { ...target.patches.get(id), [axis]: parsed.value });
  };
  const commit = () => {
    if (!latest.current() || invalid) {
      cancel();
      return;
    }
    active.current?.preview.commit();
    active.current = null;
    setDraft(null);
  };
  const step = (
    stepDirection: 1 | -1,
    modifiers: { shiftKey?: boolean; altKey?: boolean },
  ) => change(String(stepNumberValue(value, stepDirection, 1, modifiers)));
  const setSizing = (next: LayoutSizing) => {
    if (!latest.current()) return;
    cancel();
    const label = `Set ${axis} sizing`;
    editor.undo.runBatch(label, () => {
      for (const node of selectedNodes(editor)) {
        const updates = layoutSizingUpdates(editor.graph, node, direction, next);
        if (Object.keys(updates).length)
          editor.updateNodeWithUndo(node.id, updates, label);
      }
    });
  };
  useEffect(() => {
    setDraft(null);
    setInvalid(false);
    return () => {
      active.current?.preview.cancel();
      active.current = null;
    };
  }, [editor, axis, identity]);
  return {
    text: draft ?? (mixed ? "" : String(value)),
    mixed,
    invalid,
    value,
    begin,
    change,
    commit,
    cancel,
    step,
    sizing,
    options,
    setSizing,
  };
}
