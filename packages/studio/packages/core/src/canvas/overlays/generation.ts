import type { Canvas, Font } from 'canvaskit-wasm'

import type { SceneGraph } from '@exec-studio/scene-graph'
import { parseColor } from '@exec-studio/scene-graph/color'

import type { SkiaRenderer } from '#core/canvas/renderer'
import { createSceneGeometry } from '#core/geometry'

import {
  fitLabel,
  motionOf,
  visibleItems,
  type GenerationOverlayItem,
  type GenerationOverlayTheme
} from './generation-model'
import { inNodeSpace, withScreenStroke } from './outline'

/** Screen-pixel corner radius, the same 12px as every Exec card (`--radius`), at any zoom. */
const LABEL_PAD = 8
const MIN_LABEL_WIDTH = 56
const FAILED_EDGE_ALPHA = 0.45
const FAILED_WASH_ALPHA = 0.08
const EDGE_ALPHA = 0.6
const WASH_ALPHA = 0.5
const SWEEP_BAND = 0.35

function color(r: SkiaRenderer, css: string, alpha: number) {
  const parsed = parseColor(css)
  return r.ck.Color4f(parsed.r, parsed.g, parsed.b, parsed.a * alpha)
}

function roundedRect(r: SkiaRenderer, width: number, height: number, radius: number) {
  const limit = Math.min(radius, width / 2, height / 2)
  return r.ck.RRectXY(r.ck.LTRBRect(0, 0, width, height), limit, limit)
}

function drawSweep(
  r: SkiaRenderer,
  canvas: Canvas,
  width: number,
  height: number,
  position: number,
  theme: GenerationOverlayTheme
): void {
  const band = width * SWEEP_BAND
  const left = -band + position * (width + band)
  const clear = color(r, theme.sweep, 0)
  const lit = color(r, theme.sweep, 1)
  const shader = r.ck.Shader.MakeLinearGradient(
    [left, 0],
    [left + band, height * 0.25],
    [clear, lit, clear],
    [0, 0.5, 1],
    r.ck.TileMode.Clamp
  )
  try {
    r.auxFill.setShader(shader)
    canvas.drawRect(r.ck.LTRBRect(0, 0, width, height), r.auxFill)
  } finally {
    r.auxFill.setShader(null)
    shader.delete()
  }
}

function textWidth(font: Font, text: string): number {
  return font.getGlyphWidths(font.getGlyphIDs(text)).reduce((a, b) => a + b, 0)
}

/**
 * Text in screen pixels from the placeholder's own top-left corner. Every line is cut to the width of
 * the placeholder, so a long prompt never runs past its edge onto the work beside it.
 */
function drawLabels(
  r: SkiaRenderer,
  canvas: Canvas,
  item: GenerationOverlayItem,
  theme: GenerationOverlayTheme,
  width: number,
  height: number
): void {
  const font = r.labelFont
  if (!font || width < MIN_LABEL_WIDTH) return
  const paint = r.auxFill
  const fit = (text: string) =>
    fitLabel(text, width - 2 * LABEL_PAD, (candidate) => textWidth(font, candidate))
  if (item.state === 'failed') {
    paint.setColor(color(r, theme.destructive, 0.9))
    const text = fit(item.label)
    canvas.drawText(
      text,
      Math.max(LABEL_PAD, (width - textWidth(font, text)) / 2),
      height / 2,
      paint,
      font
    )
    return
  }
  paint.setColor(color(r, theme.muted, 1))
  canvas.drawText(fit(item.label), LABEL_PAD, height - LABEL_PAD - 14, paint, font)
  canvas.drawText(fit(item.caption), LABEL_PAD, height - LABEL_PAD, paint, font)
}

/**
 * Generation placeholders (design 8.4), drawn every frame in the overlay pass in screen-sized
 * units. Presentation only: it reads the document and writes nothing.
 */
export function drawGenerationOverlay(r: SkiaRenderer, canvas: Canvas, graph: SceneGraph): void {
  const overlay = r.generationOverlay
  if (!overlay) return
  const items = visibleItems(overlay, (id) => graph.getNode(id) !== undefined)
  if (items.length === 0) return
  const { theme } = overlay
  const now = performance.now()
  const geometry = createSceneGeometry(graph)
  for (const item of items) {
    const node = graph.getNode(item.nodeId)
    if (!node) continue
    const motion = motionOf(item, theme, now)
    if (motion.alpha <= 0) continue
    const failed = item.state === 'failed'
    const edge = failed
      ? color(r, theme.destructive, FAILED_EDGE_ALPHA * motion.alpha)
      : color(r, theme.edge, EDGE_ALPHA * motion.alpha)
    inNodeSpace(r, canvas, geometry, node, () => {
      const shape = roundedRect(r, node.width, node.height, node.cornerRadius)
      const wash = failed
        ? color(r, theme.destructive, FAILED_WASH_ALPHA * motion.alpha)
        : color(r, theme.wash, WASH_ALPHA * motion.alpha)
      r.auxFill.setColor(wash)
      canvas.drawRRect(shape, r.auxFill)
      if (motion.sweep !== null) {
        canvas.save()
        canvas.clipRRect(shape, r.ck.ClipOp.Intersect, true)
        drawSweep(r, canvas, node.width, node.height, motion.sweep, theme)
        canvas.restore()
      }
      withScreenStroke(r, { color: edge, width: 1 }, (paint) => canvas.drawRRect(shape, paint))
      canvas.save()
      canvas.scale(1 / r.zoom, 1 / r.zoom)
      try {
        drawLabels(r, canvas, item, theme, node.width * r.zoom, node.height * r.zoom)
      } finally {
        canvas.restore()
      }
    })
  }
}
