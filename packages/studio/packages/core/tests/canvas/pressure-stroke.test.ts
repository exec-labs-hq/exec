import { expect, test } from 'vitest'

import { SceneGraph, type SceneNode } from '@exec-studio/scene-graph'
import { colorToFill } from '@exec-studio/scene-graph/color'
import { initCanvasKit } from '@exec-studio/core/io'
import { renderNodesToSVG } from '@exec-studio/core/io/formats/svg'
import { drawingStrokePluginData, sketchPath } from '@exec-studio/core/sketch'
import { headlessRenderNodes } from '#core/io/formats/raster'

const points = [{ x: 100, y: 100, pressure: 0.1 }, { x: 200, y: 100, pressure: 1 }]

function strokeAt(weight: number, overrides: Partial<SceneNode> = {}) {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const node = graph.createNode('VECTOR', page.id, {
    ...sketchPath(points), fills: [], pluginData: drawingStrokePluginData([], points),
    strokes: [{ ...colorToFill('#123456'), align: 'CENTER', weight }], ...overrides
  })
  return { graph, page, node }
}

/** Rows of ink a little inside each end of the stroke, as exported to PNG. */
async function inkAtEnds({ graph, page, node }: ReturnType<typeof strokeAt>) {
  const ck = await initCanvasKit()
  const image = ck.MakeImageFromEncoded((await headlessRenderNodes(graph, page.id, [node.id]))!)!
  try {
    const width = image.width()
    const pixels = image.readPixels(0, 0, {
      width, height: image.height(), colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB
    })!
    const rows = (column: number) =>
      Array.from({ length: image.height() }, (_, y) => pixels[(y * width + column) * 4 + 3]).filter(a => a > 127).length
    const inked = Array.from({ length: width }, (_, column) => column).filter(column => rows(column) > 0)
    return { start: rows(inked[0] + 4), end: rows(inked.at(-1)! - 4) }
  } finally {
    image.delete()
  }
}

test('a pressure stroke exports to PNG with its pressure and keeps it when restyled', async () => {
  const heavy = await inkAtEnds(strokeAt(20))
  expect(heavy.start).toBeLessThan(heavy.end / 2)
  expect(heavy.end).toBeGreaterThanOrEqual(18)

  const { graph, page, node } = strokeAt(20)
  graph.updateNode(node.id, { strokes: [{ ...node.strokes[0], weight: 10 }], strokeWeight: 10 })
  const light = await inkAtEnds({ graph, page, node })
  expect(light.end).toBeLessThanOrEqual(11)
  expect(light.end).toBeGreaterThanOrEqual(8)
  expect(light.start).toBeLessThan(light.end / 2)
})

test('SVG draws the same pressure outline and follows weight, resize and dashing', () => {
  const output = (weight: number, overrides: Partial<SceneNode> = {}) => {
    const { graph, page, node } = strokeAt(weight, overrides)
    return renderNodesToSVG(graph, page.id, [node.id])!
  }
  const path = (svg: string) => /<path d="([^"]+)"/.exec(svg)![1]
  const heavy = output(20)
  expect(heavy).toMatch(/fill="#123456"/i)
  expect(heavy).not.toMatch(/stroke="#123456"/i)
  expect(path(output(10))).not.toBe(path(heavy))

  const { graph, page, node } = strokeAt(20)
  const vertices = node.vectorNetwork!.vertices.map(vertex => ({ ...vertex, x: vertex.x * 2 }))
  graph.updateNode(node.id, { vectorNetwork: { ...node.vectorNetwork!, vertices } })
  expect(path(renderNodesToSVG(graph, page.id, [node.id])!)).not.toBe(path(heavy))

  const dashed = output(20, { strokes: [{ ...colorToFill('#123456'), align: 'CENTER', weight: 20, dashPattern: [4, 4] }] })
  expect(dashed).toMatch(/stroke-dasharray/)
})

test('an edited path that no longer matches its pressure draws as a plain centerline', async () => {
  const stroke = strokeAt(20)
  const network = stroke.node.vectorNetwork!
  stroke.graph.updateNode(stroke.node.id, {
    vectorNetwork: { ...network, vertices: [...network.vertices, { x: 120, y: 0 }],
      segments: [...network.segments, { start: 1, end: 2, tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 } }] }
  })
  const ink = await inkAtEnds(stroke)
  expect(ink.start).toBe(ink.end)
})
