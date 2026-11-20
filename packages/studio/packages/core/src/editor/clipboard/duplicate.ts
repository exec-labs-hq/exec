import type { SceneNode } from '@exec-studio/scene-graph'
import { getAxisAlignedBoundsInParent } from '@exec-studio/scene-graph/coordinate'
import type { Rect, Vector } from '@exec-studio/scene-graph/primitives'
import { remapSketchBindings } from '#core/sketch/connectors'

import { prepareSlotEdits } from '../components/slots'
import type { EditorContext } from '../types'
import type { createClipboardPlacementActions } from './placement'
import { restoreSubtree, snapshotSubtree } from './subtree-history'

/**
 * A copy of the layer under the same parent, keeping its name as Figma does. A main component
 * outside a component set duplicates as an instance of itself.
 */
export function duplicateNode(
  ctx: Pick<EditorContext, 'graph'>,
  node: SceneNode,
  parentId: string,
  position: Vector
): SceneNode | null {
  const parent = ctx.graph.getNode(parentId)
  if (node.type === 'COMPONENT' && parent?.type !== 'COMPONENT_SET') {
    return ctx.graph.createInstance(node.id, parentId, { name: node.name, ...position })
  }
  return ctx.graph.cloneTree(node.id, parentId, { name: node.name, ...position })
}

export function createClipboardDuplicateActions(
  ctx: EditorContext,
  duplicatePosition: ReturnType<typeof createClipboardPlacementActions>['duplicatePosition']
) {
  function duplicateSelected(selectedNodes: SceneNode[]) {
    const prevSelection = new Set(ctx.state.selectedIds)
    const selectedSet = new Set(selectedNodes.map((n) => n.id))
    const topLevel = selectedNodes.filter((n) => !n.parentId || !selectedSet.has(n.parentId))
    const parents = topLevel.map((node) => node.parentId ?? ctx.state.currentPageId)
    if (!prepareSlotEdits(ctx, parents)) return

    const newRootIds: string[] = []
    const allSnapshots = new Map<string, SceneNode>()
    const pairs: { source: SceneNode; copy: SceneNode }[] = []
    function pairSubtrees(source: SceneNode, copy: SceneNode) {
      pairs.push({ source, copy })
      if (source.type !== copy.type) return
      for (const [index, id] of source.childIds.entries()) {
        const from = ctx.graph.getNode(id)
        const to = ctx.graph.getNode(copy.childIds[index])
        if (from && to) pairSubtrees(from, to)
      }
    }

    const placed: Rect[] = []
    for (const node of topLevel) {
      const parentId = node.parentId ?? ctx.state.currentPageId
      const position =
        topLevel.length === 1
          ? duplicatePosition(node, placed)
          : { x: node.x, y: node.y }
      const clone = duplicateNode(ctx, node, parentId, position)
      if (!clone) continue
      placed.push(getAxisAlignedBoundsInParent([clone], parentId, ctx.graph))
      newRootIds.push(clone.id)
      pairSubtrees(node, clone)
    }

    if (newRootIds.length > 0) {
      remapSketchBindings(ctx.graph, pairs)
      for (const id of newRootIds) {
        for (const [child, snapshot] of snapshotSubtree(ctx.graph, id)) allSnapshots.set(child, snapshot)
      }
      ctx.setSelectedIds(new Set(newRootIds))
      ctx.undo.push({
        label: 'Duplicate',
        forward: () => {
          for (const rootId of newRootIds) {
            const snapshot = allSnapshots.get(rootId)
            if (!snapshot) continue
            const parentId = snapshot.parentId ?? ctx.state.currentPageId
            restoreSubtree(ctx.graph, snapshot, parentId, allSnapshots)
          }
          ctx.setSelectedIds(new Set(newRootIds))
        },
        inverse: () => {
          for (const id of newRootIds.slice().reverse()) ctx.graph.deleteNode(id)
          ctx.setSelectedIds(prevSelection)
        }
      })
    }
  }

  return {
    duplicateSelected,
    duplicateNode: (node: SceneNode, parentId: string, position: Vector) =>
      duplicateNode(ctx, node, parentId, position)
  }
}
