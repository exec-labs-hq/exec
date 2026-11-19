import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { CanvasKit } from 'canvaskit-wasm'
import { SceneGraph } from '@exec-studio/scene-graph'

import { DeclaredImageDemand } from '#core/canvas/images/declared-demand'
import {
  PREVIEW_IMAGE_BYTES,
  PREVIEW_IMAGE_COUNT,
  PREVIEW_SINGLE_IMAGE_PIXELS
} from '#core/canvas/images/preview-thresholds'
import { ImagePreviewCache } from '#core/canvas/images/previews'
import { SkiaRenderer } from '#core/canvas/renderer'
import { createEditor } from '#core/editor'
import { initCanvasKit, renderNodesToImage } from '#core/io'
import { fontManager } from '#core/text/fonts'
const MIB = 1024 * 1024

function demandWith(sizes: Record<string, { bytes: number; pixels: number }>) {
  const demand = new DeclaredImageDemand()
  demand.setProvider((hash) => sizes[hash])
  return demand
}

describe('DeclaredImageDemand', () => {
  test('applies the same limits as the loaded-bytes policy, strictly above each', () => {
    const atByteLimit = demandWith({ a: { bytes: PREVIEW_IMAGE_BYTES, pixels: 1 } })
    atByteLimit.note('a')
    expect(atByteLimit.needsPreviews).toBe(false)
    const atPixelLimit = demandWith({ a: { bytes: 1, pixels: PREVIEW_SINGLE_IMAGE_PIXELS } })
    atPixelLimit.note('a')
    expect(atPixelLimit.needsPreviews).toBe(false)

    const overBytes = demandWith({ a: { bytes: PREVIEW_IMAGE_BYTES, pixels: 1 }, b: { bytes: 1, pixels: 1 } })
    overBytes.note('a')
    overBytes.note('b')
    expect(overBytes.needsPreviews).toBe(true)

    const overPixels = demandWith({ a: { bytes: 1, pixels: PREVIEW_SINGLE_IMAGE_PIXELS + 1 } })
    overPixels.note('a')
    expect(overPixels.needsPreviews).toBe(true)

    const many = new DeclaredImageDemand()
    many.setProvider(() => ({ bytes: 1, pixels: 1 }))
    for (let n = 0; n < PREVIEW_IMAGE_COUNT; n++) many.note(String(n))
    expect(many.needsPreviews).toBe(false)
    many.note('one more')
    expect(many.needsPreviews).toBe(true)
  })

  test('counts a hash once however often it is drawn', () => {
    const demand = demandWith({ a: { bytes: 20 * MIB, pixels: 1 } })
    for (let frame = 0; frame < 10; frame++) demand.note('a')
    expect(demand.needsPreviews).toBe(false)
  })

  test('retries a hash whose metadata is not available yet', () => {
    const sizes: Record<string, { bytes: number; pixels: number }> = {}
    const demand = demandWith(sizes)
    demand.note('late')
    expect(demand.needsPreviews).toBe(false)
    sizes.late = { bytes: 40 * MIB, pixels: 1 }
    demand.note('late')
    expect(demand.needsPreviews).toBe(true)
  })

  test('ignores metadata that is not a positive finite number and retries later', () => {
    const sizes: Record<string, { bytes: number; pixels: number }> = {
      nan: { bytes: Number.NaN, pixels: 1 },
      inf: { bytes: 1, pixels: Number.POSITIVE_INFINITY },
      zeroBytes: { bytes: 0, pixels: 1 },
      zeroPixels: { bytes: 1, pixels: 0 },
      negativeBytes: { bytes: -100 * MIB, pixels: 1 },
      negativePixels: { bytes: 1, pixels: -1 }
    }
    const demand = demandWith(sizes)
    for (let n = 0; n <= PREVIEW_IMAGE_COUNT; n++) {
      sizes[`zero-${n}`] = { bytes: 0, pixels: 0 }
      demand.note(`zero-${n}`)
    }
    for (const hash of Object.keys(sizes)) demand.note(hash)
    expect(demand.needsPreviews).toBe(false)
    sizes.zeroBytes = { bytes: 33 * MIB, pixels: 1 }
    demand.note('zeroBytes')
    expect(demand.needsPreviews).toBe(true)
  })

  test('without a provider nothing is recorded', () => {
    const demand = new DeclaredImageDemand()
    demand.note('a')
    expect(demand.needsPreviews).toBe(false)
  })

  test('clear and a new provider start the next document from zero', () => {
    const demand = demandWith({ a: { bytes: 40 * MIB, pixels: 1 } })
    demand.note('a')
    expect(demand.needsPreviews).toBe(true)
    demand.clear()
    expect(demand.needsPreviews).toBe(false)
    demand.note('a')
    demand.setProvider(() => undefined)
    expect(demand.needsPreviews).toBe(false)
  })

  test('the preview cache keeps declared demand across release and drops the provider on destroy', () => {
    const cache = new ImagePreviewCache(() => undefined)
    cache.declaredDemand.setProvider(() => ({ bytes: 40 * MIB, pixels: 1 }))
    cache.declaredDemand.note('a')
    expect(cache.declaredDemand.needsPreviews).toBe(true)
    cache.release()
    expect(cache.declaredDemand.needsPreviews).toBe(true)
    cache.destroy()
    expect(cache.declaredDemand.needsPreviews).toBe(false)
    cache.declaredDemand.note('b')
    expect(cache.declaredDemand.needsPreviews).toBe(false)
  })
})

describe('renderer preview mode', () => {
  let ck: CanvasKit
  const editors: Array<ReturnType<typeof createEditor>> = []
  const renderers: SkiaRenderer[] = []

  beforeAll(async () => {
    ck = await initCanvasKit()
  })
  afterEach(() => {
    for (const editor of editors.splice(0)) editor.dispose()
    for (const renderer of renderers.splice(0)) renderer.destroy()
    fontManager.detachProvider()
    vi.restoreAllMocks()
  })

  function solidPng(): Uint8Array {
    const surface = ck.MakeSurface(8, 8)
    if (!surface) throw new Error('CanvasKit surface unavailable')
    try {
      surface.getCanvas().clear(ck.Color4f(0.2, 0.5, 0.8, 1))
      surface.flush()
      const snap = surface.makeImageSnapshot()
      try {
        const bytes = snap.encodeToBytes()
        if (!bytes) throw new Error('Expected PNG bytes')
        return new Uint8Array(bytes)
      } finally {
        snap.delete()
      }
    } finally {
      surface.delete()
    }
  }

  function addImageGrid(graph: SceneGraph, count: number) {
    const page = graph.getPages()[0]
    const ids = Array.from({ length: count }, (_, n) =>
      graph.createNode('RECTANGLE', page.id, {
        x: (n % 8) * 40,
        y: Math.floor(n / 8) * 40,
        width: 30,
        height: 30,
        fills: [{ type: 'IMAGE', color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1, visible: true, imageHash: `hash-${n}`, imageScaleMode: 'FILL' }]
      }).id
    )
    return { pageId: page.id, ids }
  }

  /** A canvas of `count` image fills with optional declared size and demand hook. */
  function frames(
    count: number,
    size: { bytes: number; pixels: number } | null,
    opts: { omitImagePixels?: boolean; onDemand?: (hash: string, graph: SceneGraph) => void } = {}
  ) {
    const editor = createEditor({
      onImageDemand: (hash) => opts.onDemand?.(hash, editor.graph),
      ...(size ? (opts.omitImagePixels ? { imageSize: () => size } : { imagePixels: () => size.pixels, imageSize: () => size }) : {})
    })
    editors.push(editor)
    const surface = ck.MakeSurface(400, 300)
    if (!surface) throw new Error('CanvasKit surface unavailable')
    const renderer = new SkiaRenderer(ck, surface)
    renderers.push(renderer)
    const onReady = vi.fn()
    renderer.onImagePreviewReady = onReady
    editor.setCanvasKit(ck, renderer)
    renderer.imagePreviews.setDecoder({ decode: () => new Promise(() => undefined), destroy: () => undefined })
    const { pageId, ids } = addImageGrid(editor.graph, count)
    const render = () => renderer.renderFromEditorState(editor.state, editor.graph, null, 400, 300)
    return { editor, renderer, pageId, ids, onReady, render }
  }

  test('requests a repaint when declared demand crosses the limit before bytes load', () => {
    // 24 photos of 2.5 MiB each: 60 MiB declared, none of it loaded yet.
    const { renderer, onReady, render } = frames(24, { bytes: 2.5 * MIB, pixels: 6_000_000 })
    render()
    expect(onReady).toHaveBeenCalledTimes(1)
    render()
    expect(renderer.viewportImageRendering).toBe(true)
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  test('stops full-size decodes mid-frame on synchronous cache hits while keeping exports full-size', () => {
    const png = solidPng()
    const { editor, renderer, pageId, ids, onReady, render } = frames(
      24,
      { bytes: 2.5 * MIB, pixels: 6_000_000 },
      { onDemand: (hash, graph) => graph.images.set(hash, png) }
    )
    const decodeSpy = vi.spyOn(ck, 'MakeImageFromEncoded')
    render()
    // 12 * 2.5 MiB = 30 MiB fits; node 13 crosses 32 MiB and switches nodes 13..24 to previews immediately.
    expect(decodeSpy).toHaveBeenCalledTimes(12)
    expect(onReady).toHaveBeenCalledTimes(1)
    render()
    expect(renderer.viewportImageRendering).toBe(true)
    expect(renderer.imageCache.size).toBe(0)

    // Live export through renderSceneToCanvas disables demand/preview modes and still draws full-size bytes.
    decodeSpy.mockClear()
    const exported = renderNodesToImage(ck, renderer, editor.graph, pageId, [ids[12]], { scale: 1, format: 'PNG' })
    expect(exported).not.toBeNull()
    expect(decodeSpy).toHaveBeenCalledTimes(1)
  })

  test('never decodes a single >16 MP declared image at full size even on a synchronous cache hit', () => {
    const png = solidPng()
    const { onReady, render } = frames(
      1,
      { bytes: 4 * MIB, pixels: PREVIEW_SINGLE_IMAGE_PIXELS + 1 },
      { onDemand: (hash, graph) => graph.images.set(hash, png) }
    )
    const decodeSpy = vi.spyOn(ck, 'MakeImageFromEncoded')
    render()
    expect(decodeSpy).not.toHaveBeenCalled()
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  test('resets preview mode on the first frame after replaceGraph swaps in a small document', () => {
    const png = solidPng()
    const { editor, renderer, render } = frames(24, { bytes: 2.5 * MIB, pixels: 6_000_000 })
    render()
    render()
    expect(renderer.viewportImageRendering).toBe(true)

    const small = new SceneGraph()
    addImageGrid(small, 1)
    small.images.set('hash-0', png)
    editor.replaceGraph(small)
    render()
    expect(renderer.viewportImageRendering).toBe(false)
    expect(renderer.imageCache.size).toBe(1)
  })

  test('keeps preview mode across inactive backing release without full-size decodes', () => {
    const png = solidPng()
    const { editor, renderer, render } = frames(24, { bytes: 2.5 * MIB, pixels: 6_000_000 })
    for (let n = 0; n < 4; n++) editor.graph.images.set(`hash-${n}`, png)
    render()
    render()
    expect(renderer.viewportImageRendering).toBe(true)

    renderer.releaseInactiveBacking()
    const decodeSpy = vi.spyOn(ck, 'MakeImageFromEncoded')
    render()
    expect(renderer.viewportImageRendering).toBe(true)
    expect(decodeSpy).not.toHaveBeenCalled()
  })

  test('installs imageSize even when imagePixels is omitted', () => {
    const { renderer, render } = frames(24, { bytes: 2.5 * MIB, pixels: 6_000_000 }, { omitImagePixels: true })
    render()
    render()
    expect(renderer.viewportImageRendering).toBe(true)
  })

  test('keeps a small document on exact full-size images', () => {
    const { renderer, render } = frames(4, { bytes: 2.5 * MIB, pixels: 6_000_000 })
    render()
    render()
    expect(renderer.viewportImageRendering).toBe(false)
  })

  test('keeps the loaded-bytes policy when the document declares no sizes', () => {
    const { renderer, render } = frames(24, null)
    render()
    render()
    expect(renderer.viewportImageRendering).toBe(false)
  })
})
