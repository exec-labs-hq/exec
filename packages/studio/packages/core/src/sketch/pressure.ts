import type { SceneNode, Stroke, Vector } from '@exec-studio/scene-graph'
import { readPluginData, withPluginData } from '@exec-studio/scene-graph/plugin-data/field'
import { OPEN_PENCIL_PLUGIN_DATA } from '@exec-studio/scene-graph/plugin-data/fields'

export interface DrawingSample extends Vector {
  pressure?: number
}

/** Radius of a pressure-sensitive stroke at its lightest, as a share of its heaviest. */
const MIN_PRESSURE_WIDTH = 0.2

export function pressureOutline(points: readonly DrawingSample[], width: number): Vector[] | null {
  if (points.length < 2 || !points.some(point => point.pressure !== undefined)) return null
  const left: Vector[] = []
  const right: Vector[] = []
  for (let index = 0; index < points.length; index++) {
    const point = points[index]
    const before = points[Math.max(0, index - 1)]
    const after = points[Math.min(points.length - 1, index + 1)]
    const dx = after.x - before.x
    const dy = after.y - before.y
    const length = Math.hypot(dx, dy)
    if (length < 1e-7) continue
    const pressure = Math.max(0, Math.min(1, point.pressure ?? 0.5))
    const radius = width * (MIN_PRESSURE_WIDTH + (1 - MIN_PRESSURE_WIDTH) * pressure) / 2
    const nx = -dy / length * radius
    const ny = dx / length * radius
    left.push({ x: point.x + nx, y: point.y + ny })
    right.push({ x: point.x - nx, y: point.y - ny })
  }
  return left.length > 1 ? left.concat(right.reverse()) : null
}

/** Plugin data for a freehand stroke. Pressure is kept only when the stylus reported it. */
export function drawingStrokePluginData(
  entries: SceneNode['pluginData'],
  samples: readonly DrawingSample[] = []
): SceneNode['pluginData'] {
  const stroke = withPluginData(entries, OPEN_PENCIL_PLUGIN_DATA.drawingStroke, true)
  const pressured = samples.some(sample => sample.pressure !== undefined)
  return withPluginData(stroke, OPEN_PENCIL_PLUGIN_DATA.drawingPressure,
    pressured ? samples.map(sample => sample.pressure ?? 0.5) : undefined)
}

/** True when the vectors form one open polyline with a vertex for each pressure value. */
function isPolylineOf(node: SceneNode, count: number): boolean {
  const network = node.vectorNetwork
  return !!network && network.regions.length === 0 && network.vertices.length === count &&
    network.segments.length === count - 1 && network.segments.every(({ start, end, tangentStart: a, tangentEnd: b }, index) =>
      start === index && end === index + 1 && a.x === 0 && a.y === 0 && b.x === 0 && b.y === 0)
}

/**
 * The filled outline that Canvas, PNG and SVG draw for a stylus stroke, in the node's local space.
 * It is derived from the centerline and `stroke`, so resizing, editing or restyling cannot leave it stale.
 * A dashed stroke, or a path that no longer matches its recorded pressure, draws as an ordinary centerline.
 */
export function pressureStrokeOutline(
  node: SceneNode,
  stroke: Pick<Stroke, 'align' | 'weight' | 'dashPattern'>
): Vector[] | null {
  if (node.type !== 'VECTOR' || stroke.align !== 'CENTER' || stroke.dashPattern?.length ||
    node.fills.some(fill => fill.visible)) return null
  const pressure = readPluginData(node.pluginData, OPEN_PENCIL_PLUGIN_DATA.drawingPressure)
  if (!pressure || !node.vectorNetwork || !isPolylineOf(node, pressure.length)) return null
  return pressureOutline(node.vectorNetwork.vertices.map((vertex, index) =>
    ({ x: vertex.x, y: vertex.y, pressure: pressure[index] })), stroke.weight)
}
