import type { SceneGraph, SceneNode } from '@exec-studio/scene-graph'

import { nodeMedia, type MediaPath, type NodeMedia } from '#core/tools/media'

import { detectIssues } from './issues'
import type { DescribeIssue } from './issues'
import { detectRole } from './roles'
import { describeLayout, describeVisual, summarizeContainer, summarizeText } from './summaries'

interface ChildDescription extends NodeMedia {
  role: string
  name: string
  summary: string
  id: string
  issues?: DescribeIssue[]
  children?: ChildDescription[]
}

function describeChild(
  node: SceneNode,
  graph: SceneGraph,
  depth: number,
  gridSize: number,
  mediaPath: MediaPath | undefined
): ChildDescription {
  const role = detectRole(node)
  const summary =
    node.type === 'TEXT' ? summarizeText(node, graph) : summarizeContainer(node, graph)
  const result: ChildDescription = {
    role,
    name: node.name,
    summary,
    id: node.id,
    ...nodeMedia(node, mediaPath)
  }

  const issues = detectIssues(node, gridSize, graph)
  if (issues.length > 0) result.issues = issues

  if (depth > 0 && node.childIds.length > 0) {
    const kids: ChildDescription[] = []
    for (const childId of node.childIds) {
      const child = graph.getNode(childId)
      if (!child || !child.visible) continue
      kids.push(describeChild(child, graph, depth - 1, gridSize, mediaPath))
    }
    if (kids.length > 0) result.children = kids
  }
  return result
}

export function describeOneNode(
  figma: { graph: SceneGraph; mediaPath?: MediaPath },
  nodeId: string,
  depth: number,
  gridSize: number
): Record<string, unknown> {
  const raw = figma.graph.getNode(nodeId)
  if (!raw) return { id: nodeId, error: `Node "${nodeId}" not found` }

  const role = detectRole(raw)
  const visual = describeVisual(raw, figma.graph)
  const layout = describeLayout(raw)
  const issues = detectIssues(raw, gridSize, figma.graph)

  const children: ChildDescription[] = []
  for (const childId of raw.childIds) {
    const child = figma.graph.getNode(childId)
    if (!child || !child.visible) continue
    children.push(describeChild(child, figma.graph, depth - 1, gridSize, figma.mediaPath))
  }

  const result: Record<string, unknown> = {
    id: raw.id,
    name: raw.name,
    type: raw.type,
    role,
    size: `${raw.width}×${raw.height}`,
    visual,
    ...nodeMedia(raw, figma.mediaPath)
  }
  if (layout) result.layout = layout
  if (children.length > 0) result.children = children
  if (issues.length > 0) result.issues = issues
  return result
}

function countDescendants(graph: SceneGraph, nodeId: string): number {
  const node = graph.getNode(nodeId)
  if (!node) return 0
  let count = 0
  for (const childId of node.childIds) {
    count += 1 + countDescendants(graph, childId)
  }
  return count
}

export function autoDepth(graph: SceneGraph, nodeId: string): number {
  const size = countDescendants(graph, nodeId)
  if (size <= 15) return 4
  if (size <= 40) return 3
  if (size <= 100) return 2
  return 1
}
