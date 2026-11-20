import type { Canvas } from 'canvaskit-wasm'
import type { SceneGraph } from '@exec-studio/scene-graph'
import { parseColor } from '@exec-studio/scene-graph/color'
import { arrowLinesSegments, equilateralArrowPoints } from '@exec-studio/scene-graph/arrow-caps'
import type { SkiaRenderer } from '#core/canvas/renderer'
import { pressureOutline, type DrawingSample } from './pressure'
import { roughSketchPoints } from "./geometry"
import { DEFAULT_SKETCH_STYLE, drawingDashes, type SketchStyle } from './style'

export type SketchTool = 'DRAW' | 'ARROW' | 'ERASER' | 'LASER'

export interface SketchPreview {
  tool: SketchTool
  points: readonly DrawingSample[]
  style: SketchStyle
  eraseIds?: ReadonlySet<string>
}

export function drawSketchPreview(r: SkiaRenderer, canvas: Canvas, graph: SceneGraph, preview: SketchPreview) {
  const { ck, panX, panY, zoom } = r
  const { tool, style } = preview
  const points = tool === 'DRAW' ? roughSketchPoints(preview.points, style.roughness) : preview.points
  const from = points[0]
  const to = points[points.length - 1]
  const stroke = style.stroke === undefined ? DEFAULT_SKETCH_STYLE.stroke : style.stroke
  const x = (value: number) => panX + value * zoom
  const y = (value: number) => panY + value * zoom
  const weight = style.strokeWidth ?? DEFAULT_SKETCH_STYLE.strokeWidth
  const paint = new ck.Paint()
  let dash: ReturnType<typeof ck.PathEffect.MakeDash> | null = null
  try {
    paint.setAntiAlias(true)
    paint.setStyle(ck.PaintStyle.Stroke)
    paint.setStrokeCap(ck.StrokeCap.Round)
    paint.setStrokeJoin(ck.StrokeJoin.Round)
    if (tool === 'ERASER') {
      paint.setColor(ck.Color4f(0.85, 0.23, 0.29, 0.72))
      paint.setStrokeWidth(1.5)
      canvas.drawCircle(x(to.x), y(to.y), 7, paint)
      for (const id of preview.eraseIds ?? []) {
        if (!graph.getNode(id)) continue
        const b = graph.getAbsoluteBounds(id)
        canvas.drawRect(ck.LTRBRect(x(b.x) - 3, y(b.y) - 3, x(b.x + b.width) + 3, y(b.y + b.height) + 3), paint)
      }
      return
    }
    if (tool === 'LASER') {
      paint.setColor(ck.Color4f(0.94, 0.23, 0.3, 0.92))
      paint.setStrokeWidth(3)
      canvas.drawCircle(x(to.x), y(to.y), 3, paint)
    } else {
      if (!stroke) return
      const color = parseColor(stroke)
      paint.setColor(ck.Color4f(color.r, color.g, color.b, color.a))
      paint.setStrokeWidth(Math.max(1, weight * zoom))
    }
    const outline = tool === 'DRAW' && (!style.strokePattern || style.strokePattern === 'solid')
      ? pressureOutline(points, weight)
      : null
    if (outline) {
      const pressure = new ck.PathBuilder()
      const first = outline[0]
      pressure.moveTo(x(first.x), y(first.y))
      for (const point of outline.slice(1)) pressure.lineTo(x(point.x), y(point.y))
      pressure.close()
      const path = pressure.detachAndDelete()
      try {
        paint.setStyle(ck.PaintStyle.Fill)
        canvas.drawPath(path, paint)
      } finally {
        path.delete()
      }
      return
    }
    const builder = new ck.PathBuilder()
    builder.moveTo(x(from.x), y(from.y))
    for (let i = 1; i < points.length; i++) builder.lineTo(x(points[i].x), y(points[i].y))
    const angle = Math.atan2(to.y - from.y, to.x - from.x)
    const arrow = tool === 'ARROW' && (from.x !== to.x || from.y !== to.y)
    const dos = drawingDashes(style.strokePattern, weight)
    if (dos?.length && tool !== 'LASER') {
      dash = ck.PathEffect.MakeDash(dos.map(value => value * zoom), 0)
      paint.setPathEffect(dash)
    }
    const path = builder.detachAndDelete()
    try { canvas.drawPath(path, paint) } finally { path.delete() }
    if (arrow) {
      paint.setPathEffect(null)
      if (style.arrowCap === 'ARROW_EQUILATERAL') {
        const [tip, a, b] = equilateralArrowPoints(to.x, to.y, angle, weight)
        const filled = new ck.PathBuilder()
        filled.moveTo(x(tip.x), y(tip.y)).lineTo(x(a.x), y(a.y)).lineTo(x(b.x), y(b.y)).close()
        const triangle = filled.detachAndDelete()
        try {
          paint.setStyle(ck.PaintStyle.Fill)
          canvas.drawPath(triangle, paint)
        } finally {
          triangle.delete()
        }
      } else {
        for (const wing of arrowLinesSegments(to.x, to.y, angle, weight)) {
          canvas.drawLine(x(wing.from.x), y(wing.from.y), x(wing.to.x), y(wing.to.y), paint)
        }
      }
    }
  } finally {
    paint.delete()
    dash?.delete()
  }
}
