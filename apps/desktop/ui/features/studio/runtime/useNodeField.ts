import { useEffect, useRef, useState } from "react";
import type { Editor } from "@exec-studio/core/editor";
import type { NodePreview } from "@exec-studio/core/editor/node-preview";
import type { SceneNode } from "@exec-studio/scene-graph";
import {
  evaluateNumberExpression,
  stepNumberValue,
} from "@exec-studio/input/controls/number-expression/evaluate";

export function useNodeField(
  editor: Editor,
  key: keyof SceneNode,
  label: string,
  getCanEdit: () => boolean,
) {
  const ids = [...editor.state.selectedIds];
  const identity = ids.join("\0");
  const values = ids
    .map((id) => editor.graph.getNode(id)?.[key])
    .filter((value): value is number => typeof value === "number");
  const mixed = values.some((value) => value !== values[0]);
  const value = values[0] ?? 0;
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const active = useRef<{
    preview: NodePreview;
    ids: string[];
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
      preview: editor.beginNodePreview(label),
      ids: [...editor.state.selectedIds],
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
      max: key === "opacity" ? 1 : Infinity,
    });
    const valid =
      parsed.ok &&
      (!(key === "width" || key === "height" || key === "fontSize") ||
        parsed.value > 0) &&
      (key !== "opacity" || (parsed.value >= 0 && parsed.value <= 1));
    if (!parsed.ok || !valid) {
      target.preview.cancel();
      active.current = null;
      setInvalid(true);
      return;
    }
    setInvalid(false);
    for (const id of target.ids)
      target.preview.update(id, { [key]: parsed.value });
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
    direction: 1 | -1,
    modifiers: { shiftKey?: boolean; altKey?: boolean },
  ) =>
    change(
      String(
        stepNumberValue(
          value,
          direction,
          key === "opacity" ? 0.01 : 1,
          modifiers,
        ),
      ),
    );
  useEffect(() => {
    setDraft(null);
    setInvalid(false);
    return () => {
      active.current?.preview.cancel();
      active.current = null;
    };
  }, [editor, key, identity]);
  return {
    text: draft ?? (mixed ? "" : String(value)),
    mixed,
    invalid,
    begin,
    change,
    commit,
    cancel,
    step,
    value,
  };
}
