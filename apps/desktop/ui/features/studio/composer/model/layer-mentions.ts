import { readIcon, slotPropertyId, type SceneGraph, type SceneNode } from '@exec-studio/scene-graph';
import type { ComposerMentionOption, ComposerMentionResult } from '../../../conversations/composer/context/public.js';
import { chipKind, chipLabel } from './composer-chip.js';

export interface LayerMentionNode {
  id: string;
  name: string;
  type: string;
  fills?: SceneNode['fills'];
  layoutMode?: string;
  slot?: boolean;
  icon?: boolean;
  visible?: boolean;
  locked?: boolean;
  children?: LayerMentionNode[];
}

export interface LayerMentionTreeModel {
  items: readonly LayerMentionNode[];
  byId: ReadonlyMap<string, LayerMentionNode>;
}

/** Builds a page's layer tree directly from `@exec-studio/scene-graph` without pulling `@exec-studio/input` into cold boot. */
export function buildLayerMentionTreeModel(graph: SceneGraph, parentId: string): LayerMentionTreeModel {
  const byId = new Map<string, LayerMentionNode>();
  const buildChildren = (id: string): LayerMentionNode[] => {
    const parent = graph.getNode(id);
    if (!parent) return [];
    const children: LayerMentionNode[] = [];
    for (const childId of parent.childIds) {
      const sceneNode = graph.getNode(childId);
      if (!sceneNode || sceneNode.internalOnly) continue;
      const node: LayerMentionNode = {
        id: sceneNode.id,
        name: sceneNode.name,
        type: sceneNode.type,
        fills: sceneNode.fills,
        layoutMode: sceneNode.layoutMode,
        slot: Boolean(slotPropertyId(sceneNode)),
        icon: Boolean(readIcon(sceneNode)),
        visible: sceneNode.visible,
        locked: sceneNode.locked,
      };
      byId.set(node.id, node);
      if (sceneNode.childIds.length > 0) node.children = buildChildren(node.id);
      children.push(node);
    }
    return children;
  };
  return { items: buildChildren(parentId), byId };
}

/** The existing per-project node bound (contracts section 9): the most entries a search will look at. */
export const MENTION_VISIT_BOUND = 100_000;

/**
 * Case-insensitive substring match on layer names over the already-built current-page model, in tree
 * order. It stops at `limit` matches or the visit bound, and says so when it did not see everything.
 */
export function searchLayerModel(model: LayerMentionTreeModel, query: string, limit: number): ComposerMentionResult {
  const needle = query.trim().toLowerCase();
  const options: ComposerMentionOption[] = [];
  let visited = 0;
  for (const layer of model.byId.values()) {
    if (visited >= MENTION_VISIT_BOUND) return { options, truncated: true };
    visited += 1;
    if (needle && !layer.name.toLowerCase().includes(needle)) continue;
    if (options.length >= limit) return { options, truncated: true };
    const label = chipLabel(layer.name, 120);
    const kind = chipKind(layer);
    options.push({ id: layer.id, label, detail: `${label} (${kind})`, glyph: kind });
  }
  return { options, truncated: false };
}
