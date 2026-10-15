import { useEffect, useRef } from "react";
import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode } from "@exec-studio/scene-graph";
import {
  createStrokeGeometryActions,
  type StrokeGeometryActions,
} from "@exec-studio/input/controls/stroke/geometry";
import { selectedNodes } from "../model/selection.js";
interface Scrub {
  nodes: SceneNode[];
  originals: Map<string, number>;
  actions: StrokeGeometryActions;
  last: number;
}
/**
 * One miter-limit scrub over a FROZEN set of stroked nodes. The copied actions object (and its private
 * original-limit map) belongs to this gesture: it is created when the scrub begins and dropped when it
 * ends. Cancel, selection or page change, an edit-authority refusal, a frozen node disappearing and
 * unmount restore the original limits and never retarget; commit records ONE undo step. Edit authority
 * is read synchronously at every call.
 */
export function useMiterScrub(editor: Editor, getCanEdit: () => boolean) {
  const active = useRef<Scrub | null>(null);
  const identity = `${[...editor.state.selectedIds].join("\0")}|${editor.state.currentPageId}`;
  const gone = (scrub: Scrub) => scrub.nodes.some((node) => !editor.graph.getNode(node.id));
  const cancel = () => {
    const scrub = active.current;
    active.current = null;
    if (!scrub) return;
    for (const [id, limit] of scrub.originals) {
      if (editor.graph.getNode(id)) editor.updateNode(id, { strokeMiterLimit: limit });
    }
  };
  const preview = (value: number): boolean => {
    if (!getCanEdit()) {
      cancel();
      return false;
    }
    let scrub = active.current;
    if (!scrub) {
      const nodes = selectedNodes(editor);
      if (!nodes.length || nodes.some((node) => node.strokes.length === 0)) return false;
      scrub = {
        nodes,
        originals: new Map(nodes.map((node) => [node.id, node.strokeMiterLimit])),
        actions: createStrokeGeometryActions(editor, { value: nodes }),
        last: value,
      };
      active.current = scrub;
    }
    if (gone(scrub)) {
      cancel();
      return false;
    }
    scrub.last = value;
    scrub.actions.updateMiterLimit(value);
    return true;
  };
  const commit = () => {
    const scrub = active.current;
    if (!scrub) return;
    if (!getCanEdit() || gone(scrub)) {
      cancel();
      return;
    }
    active.current = null;
    scrub.actions.commitMiterLimit(scrub.last);
  };
  useEffect(() => cancel, [editor, identity]);
  return { preview, commit, cancel };
}
