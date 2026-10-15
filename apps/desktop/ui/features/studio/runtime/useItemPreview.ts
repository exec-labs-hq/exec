import { useEffect, useRef } from "react";
import type { Editor } from "@exec-studio/core/editor";
import type { NodePreview } from "@exec-studio/core/editor/node-preview";
import type { Effect, Fill, SceneNode, Stroke } from "@exec-studio/scene-graph";
import { selectedNodes } from "../model/selection.js";
export interface ListItems {
  fills: Fill;
  strokes: Stroke;
  effects: Effect;
}
export type ListKey = keyof ListItems;
interface Active<K extends ListKey> {
  edit: NodePreview;
  base: { id: string; items: ListItems[K][] }[];
}
/**
 * One owned copied NodePreview over a paint/effect list entry. The targets and their
 * original lists are frozen when the preview begins; every `apply` rebuilds from those
 * originals, so a drag never compounds. Commit records ONE undo step; cancel, selection
 * change, edit refusal and unmount restore the scene and record nothing. Edit authority
 * is read synchronously at each call.
 */
export function useItemPreview<K extends ListKey>(
  editor: Editor,
  key: K,
  label: string,
  getCanEdit: () => boolean,
) {
  const active = useRef<Active<K> | null>(null);
  const identity = [...editor.state.selectedIds].join("\0");
  const live = () =>
    active.current && !active.current.edit.closed ? active.current : null;
  const cancel = () => {
    active.current?.edit.cancel();
    active.current = null;
  };
  /** Preview `patch(item)` on entry `index` of every frozen target. False when refused. */
  const apply = (
    index: number,
    patch: (item: ListItems[K]) => Partial<ListItems[K]>,
  ): boolean => {
    if (!getCanEdit()) {
      cancel();
      return false;
    }
    let current = live();
    if (!current) {
      current = {
        edit: editor.beginNodePreview(label),
        base: selectedNodes(editor).map((node) => ({
          id: node.id,
          items: structuredClone(node[key]) as ListItems[K][],
        })),
      };
      active.current = current;
    }
    for (const entry of current.base) {
      const items = structuredClone(entry.items);
      const item = items[index];
      if (item) items[index] = { ...item, ...patch(item) } as ListItems[K];
      current.edit.update(entry.id, { [key]: items } as Partial<SceneNode>);
    }
    return true;
  };
  const commit = () => {
    const current = live();
    active.current = null;
    if (!current) return;
    if (getCanEdit()) current.edit.commit();
    else current.edit.cancel();
  };
  useEffect(() => cancel, [editor, key, identity]);
  return { apply, commit, cancel, live: () => live() !== null };
}
