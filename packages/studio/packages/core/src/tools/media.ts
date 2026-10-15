import type { SceneGraph, SceneNode } from '@exec-studio/scene-graph'

/** Where the host keeps the image with this hash, or undefined when it holds no file for it. */
export type MediaPath = (hash: string) => string | undefined

export interface NodeMedia {
  /** Files behind the node's visible image fills. */
  media?: string[]
  /** Set while an image for this layer is still generating, or after it failed. */
  generation?: 'pending' | 'failed'
}

/** The studio's mark on a layer an image request fills: set when the request starts, updated when it ends. */
const GENERATION_STATE = { pluginId: 'studio', key: 'generationState' }

function generationOf(node: SceneNode): NodeMedia['generation'] {
  const state = node.pluginData.find(
    (entry) => entry.pluginId === GENERATION_STATE.pluginId && entry.key === GENERATION_STATE.key
  )?.value
  if (state === 'failed') return 'failed'
  return state === 'pending' || state === 'running' ? 'pending' : undefined
}

/**
 * What a reader needs to use a layer's images: their files, and whether one is not ready. A coding agent
 * must be able to tell a finished image from a placeholder before it copies anything.
 */
export function nodeMedia(node: SceneNode, mediaPath: MediaPath | undefined): NodeMedia {
  const result: NodeMedia = {}
  const files = node.fills.flatMap((fill) => {
    const path = fill.type === 'IMAGE' && fill.visible && fill.imageHash ? mediaPath?.(fill.imageHash) : undefined
    return path ? [path] : []
  })
  if (files.length > 0) result.media = files
  const generation = generationOf(node)
  if (generation) result.generation = generation
  return result
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** A `get_node` result with `nodeMedia` added to the node and every described descendant. */
export function attachMedia(
  result: Record<string, unknown>,
  graph: SceneGraph,
  mediaPath: MediaPath | undefined
): Record<string, unknown> {
  const node = typeof result.id === 'string' ? graph.getNode(result.id) : undefined
  const children = Array.isArray(result.children)
    ? result.children.map((child) =>
        isRecord(child) ? attachMedia(child, graph, mediaPath) : child
      )
    : undefined
  return {
    ...result,
    ...(node ? nodeMedia(node, mediaPath) : {}),
    ...(children ? { children } : {})
  }
}
