import type { Canvas, Path } from 'canvaskit-wasm'

import type { SceneNode } from '@exec-studio/scene-graph'
import type { Color } from '@exec-studio/scene-graph/primitives'

import { pressureStrokeOutline } from '#core/sketch/pressure'

import type { SkiaRenderer } from './renderer'

/**
 * Fills the pressure outline of a stylus stroke. Returns false when the stroke draws as an ordinary
 * centerline instead. The outline is cached with the stroke weight and dropped with the node's vector paths.
 */
export function drawPressureStroke(
  r: SkiaRenderer,
  canvas: Canvas,
  node: SceneNode,
  stroke: SceneNode['strokes'][0],
  color: Color
): boolean {
  const key = `${node.id}|pressure|${stroke.weight}`
  let outline: Path[] | undefined = r.vectorStrokeOutlineCache.get(key)
  if (!outline) {
    const points = pressureStrokeOutline(node, stroke)
    if (!points) return false
    const path = new r.ck.PathBuilder()
    path.moveTo(points[0].x, points[0].y)
    for (let index = 1; index < points.length; index++) path.lineTo(points[index].x, points[index].y)
    path.close()
    outline = [path.detachAndDelete()]
    r.vectorStrokeOutlineCache.set(key, outline)
  }
  r.fillPaint.setColor(r.ck.Color4f(color.r, color.g, color.b, color.a))
  r.fillPaint.setAlphaf(stroke.opacity)
  for (const path of outline) canvas.drawPath(path, r.fillPaint)
  return true
}
