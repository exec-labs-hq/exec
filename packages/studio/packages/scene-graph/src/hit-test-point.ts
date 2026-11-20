import type { SceneGraph } from './index'
import type { SceneNode } from './types'
import { getWorldMatrix } from './coordinate'
import Matrix from './matrix'
import { hitStroke, supportsStrokeHit } from './stroke-hit'

function hasTransformedAncestor(
  node: SceneNode,
  graph: SceneGraph,
  cache: Map<string, boolean>
): boolean {
  const cached = cache.get(node.id)
  if (cached !== undefined) return cached
  const parent = node.parentId ? graph.getNode(node.parentId) : undefined
  const transformed =
    node.rotation !== 0 ||
    node.flipX ||
    node.flipY ||
    (parent ? hasTransformedAncestor(parent, graph, cache) : false)
  cache.set(node.id, transformed)
  return transformed
}

export function containsPoint(
  px: number,
  py: number,
  node: SceneNode,
  graph: SceneGraph,
  transformCache: Map<string, boolean>
): boolean {
  if (!hasTransformedAncestor(node, graph, transformCache)) {
    const absolute = graph.getAbsolutePosition(node.id)
    return (
      px >= absolute.x &&
      px <= absolute.x + node.width &&
      py >= absolute.y &&
      py <= absolute.y + node.height
    )
  }

  const m = getWorldMatrix(node, graph)

  const inv = Matrix.invert(m)
  if (!inv) return false

  const [localX, localY] = Matrix.mapPoints(inv, [px, py])
  return localX >= 0 && localX <= node.width && localY >= 0 && localY <= node.height
}

export function hitsLayer(
  px: number, py: number, node: SceneNode, graph: SceneGraph,
  transformCache: Map<string, boolean>, strokeTolerance: number
): boolean {
  if (!supportsStrokeHit(node)) return containsPoint(px, py, node, graph, transformCache)
  const inverse = Matrix.invert(getWorldMatrix(node, graph))
  if (!inverse) return false
  const [x, y] = Matrix.mapPoints(inverse, [px, py])
  return hitStroke(node, x, y, strokeTolerance)
}
