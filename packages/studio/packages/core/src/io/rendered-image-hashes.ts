import type { Fill, SceneGraph, SceneNode } from '@exec-studio/scene-graph'

/** Same lookup as the renderer's `resolvePatternSource` (canvas/fills.ts). */
function resolvePatternSource(graph: SceneGraph, sourceId: string): SceneNode | null {
  const direct = graph.getNode(sourceId)
  if (direct) return direct
  for (const node of graph.getAllNodes()) {
    if (node.source.id === sourceId) return node
  }
  return null
}

/** The fill lists the renderer draws for a node (VECTOR geometry-region fills, else node fills). */
function fillLists(node: SceneNode): readonly (readonly Fill[])[] {
  if (node.type !== 'VECTOR' || !node.fillGeometry.some((geometry) => geometry.fills?.length)) {
    return [node.fills]
  }
  return node.fillGeometry.map((geometry) => (geometry.fills?.length ? geometry.fills : node.fills))
}

function addPaint(
  graph: SceneGraph,
  paint: Fill,
  owner: SceneNode,
  hashes: Set<string>,
  patternStack: Set<string>
): void {
  if (paint.type === 'IMAGE' && paint.imageHash) {
    hashes.add(paint.imageHash)
    return
  }
  if (paint.type !== 'PATTERN') return
  const sourceId = paint.sourceNodeId
  if (!sourceId || sourceId === owner.id || sourceId === owner.source.id) return
  const source = resolvePatternSource(graph, sourceId)
  if (!source || source.width <= 0 || source.height <= 0) return
  if (patternStack.has(source.id)) return
  patternStack.add(source.id)
  try {
    // A pattern source draws only its own fills, never its strokes, children or visibility.
    for (const list of fillLists(source)) {
      for (const sourcePaint of list) {
        if (sourcePaint.visible) addPaint(graph, sourcePaint, source, hashes, patternStack)
      }
    }
  } finally {
    patternStack.delete(source.id)
  }
}

/**
 * Every image hash an unculled draw of `rootIds` can reach: node fills, geometry-region fills,
 * image strokes (never boolean-operation strokes) and pattern sources. It deliberately
 * over-includes font-blocked nodes and masks, and never omits a reachable paint.
 */
export function collectRenderedImageHashes(
  graph: SceneGraph,
  rootIds: readonly string[]
): Set<string> {
  const hashes = new Set<string>()
  const visited = new Set<string>()
  const stack = [...rootIds].reverse()
  while (stack.length > 0) {
    const id = stack.pop()
    if (id === undefined || visited.has(id)) continue
    visited.add(id)
    const node = graph.getNode(id)
    if (!node || node.internalOnly || !node.visible) continue
    for (const list of fillLists(node)) {
      for (const paint of list) {
        if (paint.visible) addPaint(graph, paint, node, hashes, new Set())
      }
    }
    if (node.type === 'BOOLEAN_OPERATION') continue
    for (const stroke of node.strokes) {
      if (stroke.visible) addPaint(graph, stroke, node, hashes, new Set())
    }
    for (let index = node.childIds.length - 1; index >= 0; index--) stack.push(node.childIds[index])
  }
  return hashes
}
