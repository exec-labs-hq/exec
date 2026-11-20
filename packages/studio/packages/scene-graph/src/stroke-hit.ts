import { arrowLinesSegments, equilateralArrowPoints, lineArrowEndpoints } from './arrow-caps'
import { OPEN_PENCIL_PLUGIN_DATA } from './plugin-data/fields'
import { readPluginData } from './plugin-data/field'
import type { SceneNode } from './types'
import type { Vector } from './primitives'

function distanceSquared(x: number, y: number, a: Vector, b: Vector): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const squared = dx * dx + dy * dy
  const t = squared === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / squared))
  return (a.x + dx * t - x) ** 2 + (a.y + dy * t - y) ** 2
}

export function supportsStrokeHit(node: SceneNode): boolean {
  return node.type === 'LINE' || (node.type === 'VECTOR' && !!node.vectorNetwork &&
    (readPluginData(node.pluginData, OPEN_PENCIL_PLUGIN_DATA.drawingStroke) === true ||
      node.name === 'Stroke' && node.vectorNetwork.regions.length === 0 && node.vectorNetwork.segments.every(
        ({ tangentStart: a, tangentEnd: b }) => a.x === 0 && a.y === 0 && b.x === 0 && b.y === 0
      )) &&
    !node.fills.some(paint => paint.visible && paint.opacity > 0))
}

/** Only native lines and marked freehand polylines need centerline lookup. */
export function hitStroke(node: SceneNode, x: number, y: number, tolerance: number): boolean {
  const strokes = node.strokes.filter(stroke => stroke.visible && stroke.opacity > 0)
  if (!strokes.length) return false
  const width = strokes.reduce((widest, stroke) => Math.max(widest, stroke.weight), 0)
  const shaftTolerance = (tolerance + width / 2) ** 2
  if (node.type === 'LINE') {
    if (distanceSquared(x, y, { x: 0, y: 0 }, { x: node.width, y: node.height }) <= shaftTolerance) return true
    const oneHead = !!readPluginData(node.pluginData, OPEN_PENCIL_PLUGIN_DATA.sketchBindings)
    for (const stroke of strokes) {
      const all = lineArrowEndpoints(node.width, node.height, stroke.cap ?? node.strokeCap)
      for (const cap of oneHead ? all.slice(-1) : all) {
        const lines = cap.cap === 'ARROW_LINES'
          ? arrowLinesSegments(cap.x, cap.y, cap.angle, stroke.weight)
          : (() => {
            const [tip, left, right] = equilateralArrowPoints(cap.x, cap.y, cap.angle, stroke.weight)
            return [{ from: tip, to: left }, { from: left, to: right }, { from: right, to: tip }]
          })()
        if (lines.some(line => distanceSquared(x, y, line.from, line.to) <= shaftTolerance)) return true
      }
    }
    return false
  }
  if (!node.vectorNetwork || x < -tolerance - width || y < -tolerance - width ||
    x > node.width + tolerance + width || y > node.height + tolerance + width) return false
  const { vertices, segments } = node.vectorNetwork
  return segments.some(({ start, end }) => {
    const a = vertices[start], b = vertices[end]
    return a && b && distanceSquared(x, y, a, b) <= shaftTolerance
  })
}
