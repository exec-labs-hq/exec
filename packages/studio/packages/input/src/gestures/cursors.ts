import { createSceneGeometry, type RotationPreview } from '@exec-studio/core/geometry'
import type { SceneGraph, SceneNode } from '@exec-studio/scene-graph'
import type { CornerPosition } from './types'
import resizeCursorSVG from '#input/assets/resize-cursor.svg?raw'
import rotateCursorSVG from '#input/assets/rotate-cursor.svg?raw'

const rotationCursorCache = new Map<number, string>()

export function buildRotationCursor(angleDeg: number): string {
  const key = Math.round(angleDeg) % 360
  let cached = rotationCursorCache.get(key)
  if (cached) return cached
  let svg: string
  if (key === 0) {
    svg = rotateCursorSVG
  } else {
    svg = rotateCursorSVG
      .replace(
        '<path',
        `<g transform='translate(1002 2110) rotate(${key}) translate(-1002 -2110)'><path`
      )
      .replace('</svg>', '</g></svg>')
  }
  cached = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, auto`
  rotationCursorCache.set(key, cached)
  return cached
}

export function cornerRotationCursor(
  corner: CornerPosition,
  node: SceneNode,
  graph: SceneGraph,
  preview?: RotationPreview | null
): string {
  const direction = createSceneGeometry(graph, preview).direction(node, {
    x: corner === 'nw' || corner === 'sw' ? -1 : 1,
    y: corner === 'nw' || corner === 'ne' ? -1 : 1
  })
  return buildRotationCursor((Math.atan2(direction.y, direction.x) * 180) / Math.PI + 135)
}

export function buildResizeCursor(angleDeg: number): string {
  const normalized = ((Math.round(angleDeg) % 360) + 360) % 360

  const svg = resizeCursorSVG
    .replace(
      '<path',
      `<g transform='translate(512 512) rotate(${normalized}) translate(-512 -512)'><path`
    )
    .replace('</svg>', '</g></svg>')
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, auto`
}
