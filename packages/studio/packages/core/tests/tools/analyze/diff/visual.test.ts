import { beforeAll, describe, expect, test } from 'bun:test'

import { expectDefined } from '#core-tests/helpers/assert'
import { resolveSelectionRenderGraph } from '#core/io/formats/raster/selection-graph'

import { FigmaAPI } from '@exec-studio/core/figma-api'
import {
  createCanvasKitRasterCodec,
  headlessRenderNodes,
  initCanvasKit
} from '@exec-studio/core/io/formats/raster'
import { ALL_TOOLS } from '@exec-studio/core/tools'
import { getWorldMatrix, SceneGraph, type Color } from '@exec-studio/scene-graph'
import type { Rect } from '@exec-studio/scene-graph/primitives'

type VisualDiff = {
  error?: string
  mimeType?: string
  width?: number
  height?: number
  changedPixels?: number
  changedRatio?: number
  changedBounds?: Rect | null
}

let codec: ReturnType<typeof createCanvasKitRasterCodec>

beforeAll(async () => {
  codec = createCanvasKitRasterCodec(await initCanvasKit())
})

const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 }
const BLUE: Color = { r: 0, g: 0, b: 1, a: 1 }

function setup() {
  const graph = new SceneGraph()
  const figma = new FigmaAPI(graph)
  figma.exportImage = (ids, options) =>
    headlessRenderNodes(graph, options.pageId ?? figma.currentPageId, ids, options)
  figma.rasterCodec = codec

  const card = figma.createFrame()
  card.resize(100, 60)
  card.fills = [{ type: 'SOLID', color: WHITE, opacity: 1, visible: true }]
  const swatch = figma.createRectangle()
  swatch.x = 60
  swatch.y = 20
  swatch.resize(20, 20)
  swatch.fills = [{ type: 'SOLID', color: BLUE, opacity: 1, visible: true }]
  card.appendChild(swatch)
  return { figma, card }
}

async function visualDiff(figma: FigmaAPI, args: Record<string, unknown>) {
  const tool = expectDefined(ALL_TOOLS.find((candidate) => candidate.name === 'diff_visual'))
  return (await tool.execute(figma, args)) as VisualDiff
}

describe('diff_visual', () => {
  test('reports no changed pixels for an identical copy', async () => {
    const { figma, card } = setup()
    const copy = card.clone()
    copy.x = 300

    const result = await visualDiff(figma, { from: card.id, to: copy.id })
    expect(result.error).toBeUndefined()
    expect(result.mimeType).toBe('image/png')
    expect(result.changedPixels).toBe(0)
    expect(result.changedBounds).toBeNull()
  })

  test('locates a fill change in source-node coordinates', async () => {
    const { figma, card } = setup()
    const copy = card.clone()
    copy.x = 300
    const copiedSwatch = expectDefined(copy.children[0], 'copied swatch')
    copiedSwatch.fills = [
      { type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }
    ]

    const result = await visualDiff(figma, { from: card.id, to: copy.id, scale: 2 })
    expect(result.width).toBe(200)
    expect(result.changedPixels).toBeGreaterThan(0)
    expect(result.changedRatio).toBeCloseTo((40 * 40) / (200 * 120), 2)
    expect(result.changedBounds).toEqual({ x: 60, y: 20, width: 20, height: 20 })
  })

  test('applies the same max-edge bound as export_image', async () => {
    const { figma, card } = setup()
    const copy = card.clone()

    const result = await visualDiff(figma, { from: card.id, to: copy.id, scale: 4, maxEdge: 64 })
    expect(result.width).toBe(64)
  })
})


test.each([false, true])('a selected line retains its world endpoints in a rotated frame (flipped: %s)', (flipX) => {
  const graph = new SceneGraph()
  const page = expectDefined(graph.getPages()[0])
  const frame = graph.createNode('FRAME', page.id, { x: 80, y: 50, width: 170, height: 120, rotation: 37, flipX })
  const line = graph.createNode('LINE', frame.id, { x: 11, y: 18, width: 60, rotation: -13 })
  const selection = expectDefined(resolveSelectionRenderGraph(graph, page.id, [line.id]))
  const copy = expectDefined(selection.graph.getNode(line.id))

  expect(selection.graph).not.toBe(graph)
  expect(copy.parentId).toBe(page.id)
  expect(line.parentId).toBe(frame.id)
  const expected = getWorldMatrix(line, graph)
  const actual = getWorldMatrix(copy, selection.graph)
  actual.forEach((coordinate, index) => expect(coordinate).toBeCloseTo(expected[index], 8))
})
