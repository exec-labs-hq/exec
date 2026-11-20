import type { SceneGraph, SceneNode } from '@exec-studio/scene-graph'
import type { Color } from '@exec-studio/scene-graph/primitives'
import { readPluginData, withPluginData } from '@exec-studio/scene-graph/plugin-data/field'
import { OPEN_PENCIL_PLUGIN_DATA } from '@exec-studio/scene-graph/plugin-data/fields'

const field = OPEN_PENCIL_PLUGIN_DATA.drawingPageBackground

export function drawingPageBackground(page: SceneNode | undefined): Color | undefined {
  return page?.type === 'CANVAS' ? readPluginData(page.pluginData, field) : undefined
}

export function drawingPageBackgroundPatch(page: SceneNode, color: Color | null): Partial<SceneNode> {
  if (page.type !== 'CANVAS') throw new Error('A background needs a Canvas page')
  return { pluginData: withPluginData(page.pluginData, field, color ?? undefined) }
}

/** Clear only unlocked layers. A branch containing a lock is retained and traversed for removable layers. */
export function clearablePageLayers(graph: SceneGraph, pageId: string): string[] {
  const page = graph.getNode(pageId)
  if (page?.type !== 'CANVAS' || page.locked) return []
  const blocked = new Set<string>()
  const remaining = [...page.childIds]
  for (let index = 0; index < remaining.length; index++) {
    const node = graph.getNode(remaining[index])
    if (!node) continue
    if (node.locked) {
      for (let id: string | null = node.id; id && !blocked.has(id); id = graph.getNode(id)?.parentId ?? null) {
        blocked.add(id)
        if (id === pageId) break
      }
    } else {
      for (const child of node.childIds) remaining.push(child)
    }
  }
  const result: string[] = []
  const roots = [...page.childIds].reverse()
  while (roots.length) {
    const id = roots.pop()!
    const node = graph.getNode(id)
    if (!node || node.locked) continue
    if (!blocked.has(id)) result.push(id)
    else for (let index = node.childIds.length - 1; index >= 0; index--) roots.push(node.childIds[index])
  }
  return result
}
