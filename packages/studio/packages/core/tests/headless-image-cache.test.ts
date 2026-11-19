import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { CanvasKit, Image } from 'canvaskit-wasm'
import { computeImageHash, SceneGraph } from '@exec-studio/scene-graph'

import { createImageCache, ONE_SHOT_IMAGE_CACHE_BYTES } from '#core/canvas/images/cache'
import { acquireHeadlessExportLease, getCanvasKit, __resetCanvasKitForTests } from '#core/canvaskit'
import { disposeHeadlessRenderer, headlessRenderNodes } from '#core/io/formats/raster'
import { __peekHeadlessRendererForTests } from '#core/io/formats/raster/headless'
import { fontManager } from '#core/text/fonts'

const MIB = 1024 * 1024
let ck: CanvasKit

beforeAll(async () => {
  ck = await getCanvasKit()
  const inter = await fontManager.fetchBundledFont('/Inter-Regular.ttf')
  if (!inter) throw new Error('Expected bundled Inter-Regular.ttf')
  fontManager.markLoaded('Inter', 'Regular', inter)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await disposeHeadlessRenderer()
  fontManager.detachProvider()
  __resetCanvasKitForTests()
})

function solidPng(red: number): Uint8Array {
  const surface = ck.MakeSurface(16, 16)
  if (!surface) throw new Error('Expected raster surface')
  try {
    surface.getCanvas().clear(ck.Color4f(red, 0.4, 0.6, 1))
    surface.flush()
    const snapshot = surface.makeImageSnapshot()
    try {
      const encoded = snapshot.encodeToBytes(ck.ImageFormat.PNG, 100)
      if (!encoded) throw new Error('Expected encoded PNG')
      return new Uint8Array(encoded)
    } finally {
      snapshot.delete()
    }
  } finally {
    surface.delete()
  }
}

/** Three image rectangles; the first two share one image, as repeated artwork does. */
function imageScene() {
  const graph = new SceneGraph()
  const pageId = graph.getPages()[0].id
  const hashes = [0.9, 0.2].map((red) => {
    const bytes = solidPng(red)
    const hash = computeImageHash(bytes)
    graph.images.set(hash, bytes)
    return hash
  })
  const fill = (imageHash: string) => ({
    type: 'IMAGE' as const,
    color: { r: 1, g: 1, b: 1, a: 1 },
    opacity: 1,
    visible: true,
    imageHash,
    imageScaleMode: 'FILL' as const
  })
  const ids = [hashes[0], hashes[0], hashes[1]].map(
    (hash, index) =>
      graph.createNode('RECTANGLE', pageId, { x: index * 40, y: 0, width: 32, height: 32, fills: [fill(hash)] }).id
  )
  return { graph, pageId, ids }
}

/** A stand-in image that only reports its size; the cache never looks inside. */
function fakeImage(sizeMiB: number) {
  const pixels = Math.floor(Math.sqrt((sizeMiB * MIB) / 4 / (4 / 3)))
  const image = { width: () => pixels, height: () => pixels, delete: vi.fn() }
  return image as unknown as Image & { delete: ReturnType<typeof vi.fn> }
}

describe('export renderer image cache', () => {
  test('holds only a few decoded images, so a large export does not grow the WebAssembly heap', async () => {
    const lease = acquireHeadlessExportLease()
    try {
      const { graph, pageId, ids } = imageScene()
      await headlessRenderNodes(graph, pageId, ids)
      const renderer = __peekHeadlessRendererForTests()!
      const images = [fakeImage(40), fakeImage(40), fakeImage(40)]
      for (const [index, image] of images.entries()) renderer.imageCache.set(`image-${index}`, image)

      expect(renderer.imageCache.size).toBe(1)
      expect(renderer.imageCache.weight).toBeLessThanOrEqual(ONE_SHOT_IMAGE_CACHE_BYTES)
      expect(images[0].delete).toHaveBeenCalledTimes(1)
      expect(images[1].delete).toHaveBeenCalledTimes(1)
      expect(images[2].delete).not.toHaveBeenCalled()
    } finally {
      lease()
    }
  })

  test('draws an image heavier than the cache and releases it, without changing the output', async () => {
    const lease = acquireHeadlessExportLease()
    try {
      const { graph, pageId, ids } = imageScene()
      const standard = await headlessRenderNodes(graph, pageId, ids)

      const renderer = __peekHeadlessRendererForTests()!
      renderer.imageCache.clear()
      renderer.imageCache = createImageCache(384 * MIB)
      const unbounded = await headlessRenderNodes(graph, pageId, ids)

      renderer.imageCache = createImageCache(1)
      const uncached = await headlessRenderNodes(graph, pageId, ids)
      expect(renderer.imageCache.size).toBe(0)

      expect(standard).not.toBeNull()
      expect(Buffer.from(unbounded!).equals(Buffer.from(standard!))).toBe(true)
      expect(Buffer.from(uncached!).equals(Buffer.from(standard!))).toBe(true)

      // The comparison is meaningful only if the images are really drawn.
      graph.images.clear()
      const withoutImages = await headlessRenderNodes(graph, pageId, ids)
      expect(Buffer.from(withoutImages!).equals(Buffer.from(standard!))).toBe(false)
    } finally {
      lease()
    }
  })
})
