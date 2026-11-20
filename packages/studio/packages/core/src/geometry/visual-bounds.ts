import type { SceneGraph } from '@exec-studio/scene-graph'
import { getAxisAlignedWorldBounds } from '@exec-studio/scene-graph/coordinate'
import { computeDescendantVisualBounds } from '@exec-studio/scene-graph/geometry'

/** Visual extent for a page or selection, including nested world transforms and stroke overflow. */
export function worldVisualBounds(graph: SceneGraph, nodeIds: readonly string[]) {
  return computeDescendantVisualBounds(
    nodeIds,
    id => graph.getNode(id),
    id => graph.getAbsolutePosition(id),
    id => {
      const node = graph.getNode(id)
      return node && getAxisAlignedWorldBounds(node, graph)
    }
  )
}
