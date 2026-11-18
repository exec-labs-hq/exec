import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { CanvasKit, PathEffect } from 'canvaskit-wasm'

import { SceneGraph, type Stroke } from '@exec-studio/scene-graph'

import { SkiaRenderer } from '#core/canvas/renderer'
import { drawDashedRRectWithSolidCorners, drawStyledRRectStroke } from '#core/canvas/strokes'
import { initCanvasKit } from '#core/io'

let ck: CanvasKit
const renderers: SkiaRenderer[] = []
const effects: PathEffect[] = []

const BLACK = { r: 0, g: 0, b: 0, a: 1 }
const WHITE = { r: 1, g: 1, b: 1, a: 1 }

beforeAll(async () => {
  ck = await initCanvasKit()
})

afterEach(() => {
  for (const renderer of renderers.splice(0)) renderer.destroy()
  for (const effect of effects.splice(0)) {
    if (!effect.isDeleted()) effect.delete()
  }
  vi.restoreAllMocks()
})

function createRenderer(width = 128, height = 128): SkiaRenderer {
  const surface = ck.MakeSurface(width, height)
  if (!surface) throw new Error('CanvasKit surface unavailable')
  const value = new SkiaRenderer(ck, surface)
  value.viewportWidth = width
  value.viewportHeight = height
  renderers.push(value)
  return value
}

function captureDashEffects(): void {
  const makeDash = ck.PathEffect.MakeDash.bind(ck.PathEffect)
  vi.spyOn(ck.PathEffect, 'MakeDash').mockImplementation((intervals, phase) => {
    const effect = makeDash(intervals, phase)
    if (effect) effects.push(effect)
    return effect
  })
}

function makeDashedStroke(dashPattern: number[], align: Stroke['align'] = 'CENTER'): Stroke {
  return {
    type: 'SOLID',
    color: BLACK,
    weight: 4,
    opacity: 1,
    visible: true,
    align,
    dashPattern
  }
}

function readRowAlphas(renderer: SkiaRenderer, y: number, x0: number, width: number): number[] {
  renderer.surface.flush()
  const snapshot = renderer.surface.makeImageSnapshot()
  try {
    const pixels = snapshot.readPixels(x0, y, {
      width,
      height: 1,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB
    })
    if (!pixels) throw new Error('readPixels returned null')
    const alphas: number[] = []
    for (let i = 3; i < pixels.length; i += 4) alphas.push(pixels[i] ?? 0)
    return alphas
  } finally {
    snapshot.delete()
  }
}

test('renderer paints and HUD release MakeDash handles immediately while preserving dashed drawing', () => {
  captureDashEffects()
  const renderer = createRenderer(160, 160)
  expect(effects).toHaveLength(1)
  expect(effects[0].isDeleted()).toBe(true)

  const canvas = renderer.surface.getCanvas()
  canvas.clear(ck.TRANSPARENT)
  renderer.parentOutlinePaint.setColor(ck.Color4f(0, 0, 0, 1))
  renderer.parentOutlinePaint.setStrokeWidth(2)
  canvas.drawLine(8, 20, 88, 20, renderer.parentOutlinePaint)
  const outlineAlphas = readRowAlphas(renderer, 20, 10, 70)
  expect(outlineAlphas.some((a) => a > 200)).toBe(true)
  expect(outlineAlphas.some((a) => a < 50)).toBe(true)

  renderer.profiler.beginFrame()
  renderer.profiler.endFrame()
  renderer.profiler.setVisible(true)
  renderer.profiler.drawHUD(canvas, false)
  expect(effects).toHaveLength(2)
  expect(effects[1].isDeleted()).toBe(true)
})

test('strokes helpers delete temporary MakeDash handles and clear strokePaint pathEffect', () => {
  captureDashEffects()
  const renderer = createRenderer(128, 128)
  effects.splice(0)

  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const node = graph.createNode('ROUNDED_RECTANGLE', page.id, {
    width: 80,
    height: 40,
    cornerRadius: 8,
    fills: []
  })
  const canvas = renderer.surface.getCanvas()
  canvas.clear(ck.TRANSPARENT)

  const stroke = makeDashedStroke([6])
  drawDashedRRectWithSolidCorners(renderer, canvas, node, stroke, BLACK, 8, 0)
  const rrect = ck.RRectXY(ck.LTRBRect(0, 0, 80, 40), 8, 8)
  drawStyledRRectStroke(renderer, canvas, rrect, node, stroke, BLACK, 0)

  expect(effects).toHaveLength(2)
  expect(effects.every((effect) => effect.isDeleted())).toBe(true)

  // Verify strokePaint has no lingering dash effect on subsequent solid drawing.
  renderer.strokePaint.setColor(ck.Color4f(0, 0, 0, 1))
  renderer.strokePaint.setStrokeWidth(4)
  canvas.drawLine(10, 100, 90, 100, renderer.strokePaint)
  const solidAlphas = readRowAlphas(renderer, 100, 14, 72)
  expect(solidAlphas.every((a) => a > 200)).toBe(true)
})

test('scene dashed vector and regular strokes delete MakeDash handles and do not pollute strokePaint', () => {
  captureDashEffects()
  const renderer = createRenderer(160, 160)
  effects.splice(0)

  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  renderer.pageId = page.id
  renderer.pageColor = WHITE

  // ELLIPSE with odd-length dashPattern exercises drawRegularStroke + normalizeDashPattern.
  graph.createNode('ELLIPSE', page.id, {
    x: 10,
    y: 10,
    width: 60,
    height: 40,
    fills: [],
    strokes: [makeDashedStroke([5])]
  })

  // VECTOR with vectorNetwork + dashPattern exercises drawVectorPathStrokes.
  graph.createNode('VECTOR', page.id, {
    x: 10,
    y: 60,
    width: 80,
    height: 20,
    fills: [],
    strokes: [makeDashedStroke([6, 4])],
    vectorNetwork: {
      vertices: [
        { x: 0, y: 10, handleMirroring: 'NONE' },
        { x: 80, y: 10, handleMirroring: 'NONE' }
      ],
      segments: [
        {
          start: 0,
          end: 1,
          tangentStart: { x: 0, y: 0 },
          tangentEnd: { x: 0, y: 0 }
        }
      ],
      regions: []
    }
  })

  renderer.render(graph, new Set(), {}, 1)
  expect(effects.length).toBeGreaterThanOrEqual(2)
  expect(effects.every((effect) => effect.isDeleted())).toBe(true)

  // After drawRegularStroke, strokePaint must not retain a dashed PathEffect.
  const canvas = renderer.surface.getCanvas()
  canvas.clear(ck.TRANSPARENT)
  renderer.strokePaint.setColor(ck.Color4f(0, 0, 0, 1))
  renderer.strokePaint.setStrokeWidth(4)
  canvas.drawLine(10, 130, 110, 130, renderer.strokePaint)
  const solidAlphas = readRowAlphas(renderer, 130, 15, 90)
  expect(solidAlphas.every((a) => a > 200)).toBe(true)
})
