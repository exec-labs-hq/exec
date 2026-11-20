import type { SceneGraph } from '@exec-studio/scene-graph'
import { worldVisualBounds } from '#core/geometry/visual-bounds'

export function computeContentBounds(graph: SceneGraph, nodeIds: string[]) {
  return worldVisualBounds(graph, nodeIds)
}
