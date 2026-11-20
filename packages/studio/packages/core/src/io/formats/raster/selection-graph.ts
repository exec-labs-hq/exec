import { getWorldMatrix, localTransformFromWorld, type SceneGraph } from '@exec-studio/scene-graph'
import { extractExportGraph, findPageId } from '#core/io/subgraph'

export function isSinglePageSelection(graph: SceneGraph, pageId: string, nodeIds: string[]): boolean {
  return nodeIds.every((nodeId) => findPageId(graph, nodeId) === pageId)
}

export function nodeNeedsSceneBackdrop(graph: SceneGraph, nodeId: string): boolean {
  const node = graph.getNode(nodeId)
  if (!node) return false
  if (node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') return true
  if (node.effects.some((effect) => effect.visible && effect.type === 'BACKGROUND_BLUR')) {
    return true
  }
  return node.childIds.some((childId) => nodeNeedsSceneBackdrop(graph, childId))
}

export function prepareSelectionRenderGraph(
  source: SceneGraph,
  renderGraph: SceneGraph,
  pageId: string,
  nodeIds: string[]
): void {
  const page = renderGraph.getNode(pageId)
  if (!page) return

  const pageWorld = getWorldMatrix(page, renderGraph)
  page.childIds = nodeIds.filter((nodeId) => renderGraph.getNode(nodeId) !== undefined)
  for (const nodeId of page.childIds) {
    const node = renderGraph.getNode(nodeId)
    const sourceNode = source.getNode(nodeId)
    if (!node || !sourceNode) continue
    if (sourceNode.parentId === pageId) continue
    const transform = localTransformFromWorld(sourceNode, getWorldMatrix(sourceNode, source), pageWorld)
    if (transform) Object.assign(node, transform, { parentId: pageId })
  }
  renderGraph.clearAbsPosCache()
}

/** Prepare a selected subgraph in page space unless blending needs the original page. */
export function resolveSelectionRenderGraph(graph: SceneGraph, pageId: string, nodeIds: string[]) {
  const extracted = extractExportGraph(graph, { scope: 'selection', nodeIds })
  if (!extracted.pageId) return null
  if (nodeIds.some((nodeId) => nodeNeedsSceneBackdrop(graph, nodeId))) return { graph, pageId }
  prepareSelectionRenderGraph(graph, extracted.graph, extracted.pageId, nodeIds)
  return { graph: extracted.graph, pageId: extracted.pageId }
}
