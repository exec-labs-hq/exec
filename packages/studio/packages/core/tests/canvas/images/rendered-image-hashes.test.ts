import { beforeAll, describe, expect, test } from 'bun:test'

import { expectDefined } from '#core-tests/helpers/assert'

import { SceneGraph, type Fill } from '@exec-studio/scene-graph'

import { SkiaRenderer } from '#core/canvas/renderer'
import { getCanvasKit } from '#core/canvaskit'
import { collectRenderedImageHashes } from '#core/io/rendered-image-hashes'

let ck: Awaited<ReturnType<typeof getCanvasKit>>
beforeAll(async () => {
  ck = await getCanvasKit()
})

const image = (hash: string, visible = true): Fill => ({
  type: 'IMAGE',
  color: { r: 0, g: 0, b: 0, a: 1 },
  opacity: 1,
  visible,
  imageHash: hash,
  imageScaleMode: 'FILL'
})
const pattern = (sourceNodeId: string): Fill => ({
  type: 'PATTERN',
  color: { r: 0, g: 0, b: 0, a: 1 },
  opacity: 1,
  visible: true,
  sourceNodeId,
  scale: 1
})

function fixture() {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const frame = graph.createNode('FRAME', page.id, { width: 100, height: 100, fills: [image('fill')] })
  graph.createNode('RECTANGLE', frame.id, {
    width: 20,
    height: 20,
    fills: [image('hidden-fill', false)],
    strokes: [{ ...image('stroke'), weight: 2, align: 'CENTER' }]
  })
  graph.createNode('RECTANGLE', frame.id, { width: 20, height: 20, visible: false, fills: [image('hidden-node')] })
  const source = graph.createNode('RECTANGLE', page.id, {
    width: 10,
    height: 10,
    fills: [image('pattern-source')]
  })
  graph.createNode('RECTANGLE', frame.id, { width: 20, height: 20, fills: [pattern(source.id)] })
  return { graph, page, frame }
}

describe('collectRenderedImageHashes', () => {
  test('lists node fills, image strokes and out-of-selection pattern sources, never hidden paints', () => {
    const { graph, frame } = fixture()
    expect([...collectRenderedImageHashes(graph, [frame.id])].sort()).toEqual([
      'fill',
      'pattern-source',
      'stroke'
    ])
  })

  test('equals the hashes the real renderer demands for the same roots', () => {
    const { graph, frame } = fixture()
    const surface = expectDefined(ck.MakeSurface(200, 200), 'surface')
    const renderer = new SkiaRenderer(ck, surface)
    const demanded = new Set<string>()
    try {
      renderer.onImageDemand = (hash) => demanded.add(hash)
      renderer.imageDemandMode = true
      renderer.renderNode(surface.getCanvas(), graph, frame.id, {})
      expect([...collectRenderedImageHashes(graph, [frame.id])].sort()).toEqual([...demanded].sort())
      expect(demanded.size).toBe(3)
    } finally {
      surface.delete()
    }
  })

  test('the renderer demands nothing unless demand mode is on', () => {
    const { graph, frame } = fixture()
    const surface = expectDefined(ck.MakeSurface(200, 200), 'surface')
    const renderer = new SkiaRenderer(ck, surface)
    let calls = 0
    try {
      renderer.onImageDemand = () => {
        calls++
      }
      renderer.renderNode(surface.getCanvas(), graph, frame.id, {})
      expect(calls).toBe(0)
    } finally {
      surface.delete()
    }
  })
})
