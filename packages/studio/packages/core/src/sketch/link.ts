import type { SceneNode } from '@exec-studio/scene-graph'
import { readPluginData, withPluginData } from '@exec-studio/scene-graph/plugin-data/field'
import { OPEN_PENCIL_PLUGIN_DATA } from '@exec-studio/scene-graph/plugin-data/fields'

const field = OPEN_PENCIL_PLUGIN_DATA.drawingLink

export function parseDrawingLink(value: string): URL | null {
  if (value.length > 2048) return null
  try {
    const url = new URL(value.trim())
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.href.length > 2048) return null
    return url
  } catch {
    return null
  }
}

export function drawingLink(node: Pick<SceneNode, 'pluginData'>): URL | null {
  const stored = readPluginData(node.pluginData, field)
  return stored ? parseDrawingLink(stored) : null
}

export function drawingLinkPatch(node: Pick<SceneNode, 'pluginData'>, url: URL): Partial<SceneNode> {
  const link = parseDrawingLink(url.href)
  if (!link) throw new Error('The URL must use HTTP or HTTPS.')
  return { pluginData: withPluginData(node.pluginData, field, link.href) }
}
