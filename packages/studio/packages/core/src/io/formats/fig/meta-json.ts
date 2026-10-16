import type { SceneGraph } from '@exec-studio/scene-graph'
import type { Color } from '@exec-studio/scene-graph/primitives'

import { CANVAS_BG_COLOR } from '#core/constants'
import { safeColor } from '#core/kiwi/fig/node-change/serialize'

function isColorLike(value: unknown): value is Color {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.r === 'number' &&
    typeof candidate.g === 'number' &&
    typeof candidate.b === 'number' &&
    typeof candidate.a === 'number'
  )
}

function pageBackgroundColor(graph: SceneGraph, pageId: string | undefined): Color {
  const page = pageId ? graph.getNode(pageId) : undefined
  const rawBg = page?.source.fig.rawNodeFields.backgroundColor
  if (isColorLike(rawBg)) return safeColor(rawBg)
  return { ...CANVAS_BG_COLOR }
}

function pngDimensions(png: Uint8Array): { width: number; height: number } {
  if (
    png.byteLength >= 24 &&
    png[0] === 0x89 &&
    png[1] === 0x50 &&
    png[2] === 0x4e &&
    png[3] === 0x47
  ) {
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    if (width > 0 && height > 0) return { width, height }
  }
  return { width: 1, height: 1 }
}

function pageRenderCoordinates(
  graph: SceneGraph,
  pageId: string | undefined
): { x: number; y: number; width: number; height: number } {
  const children = pageId
    ? graph.getChildren(pageId).filter((child) => child.visible && !child.internalOnly)
    : []
  if (children.length === 0) return { x: 0, y: 0, width: 1, height: 1 }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const child of children) {
    minX = Math.min(minX, child.x)
    minY = Math.min(minY, child.y)
    maxX = Math.max(maxX, child.x + child.width)
    maxY = Math.max(maxY, child.y + child.height)
  }
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY))
  }
}

export function buildFigMetaJSON(
  graph: SceneGraph,
  pageId: string | undefined,
  thumbnailPNG: Uint8Array
): string {
  const targetPageId = pageId ?? graph.getPages(false)[0]?.id
  const fileName = graph.getNode(graph.rootId)?.name || 'Document'
  return JSON.stringify({
    client_meta: {
      background_color: pageBackgroundColor(graph, targetPageId),
      thumbnail_size: pngDimensions(thumbnailPNG),
      render_coordinates: pageRenderCoordinates(graph, targetPageId)
    },
    file_name: fileName,
    developer_related_links: [],
    exported_at: new Date().toISOString()
  })
}
