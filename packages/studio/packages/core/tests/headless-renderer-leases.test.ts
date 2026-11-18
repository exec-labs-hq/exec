import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { CanvasKit, CanvasKitInitOptions } from 'canvaskit-wasm'
import { computeImageHash, SceneGraph, type SceneNode } from '@exec-studio/scene-graph'
import { withFigExportRuntime } from '#core/canvas/text/shape'
import {
  __resetCanvasKitForTests,
  __setCanvasKitFactoryForTests,
  acquireHeadlessExportLease,
  activeHeadlessExportLeaseCount,
  getCanvasKit,
  waitForZeroHeadlessExportLeases
} from '#core/canvaskit'
import { exportFigFile } from '#core/io/formats/fig'
import {
  disposeHeadlessRenderer,
  disposeHeadlessRendererIfIdle,
  headlessRenderNodes,
  headlessRenderThumbnail
} from '#core/io/formats/raster'
import { __peekHeadlessRendererForTests } from '#core/io/formats/raster/headless'
import { fontManager } from '#core/text/fonts'

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
let realNodeFullInit: (opts?: CanvasKitInitOptions) => Promise<CanvasKit>

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  return {
    promise: new Promise<T>((res) => {
      resolve = res
    }),
    resolve
  }
}

function makeSolidPng(ck: CanvasKit, size = 8): Uint8Array {
  const surface = ck.MakeSurface(size, size)
  if (!surface) throw new Error('Expected raster surface')
  try {
    surface.getCanvas().clear(ck.Color4f(0.9, 0.2, 0.3, 1))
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

function createTextScene(): {
  graph: SceneGraph
  pageId: string
  frameId: string
  textNode: SceneNode
} {
  const graph = new SceneGraph()
  const pageId = graph.getPages()[0].id
  const frame = graph.createNode('FRAME', pageId, {
    name: 'Card',
    x: 0,
    y: 0,
    width: 200,
    height: 100
  })
  const textNode = graph.createNode('TEXT', frame.id, {
    name: 'Title',
    x: 12,
    y: 12,
    width: 160,
    height: 28,
    fontFamily: 'Inter',
    fontSize: 16,
    lineHeight: 22,
    text: 'Headless export lease'
  })
  return { graph, pageId, frameId: frame.id, textNode }
}

beforeAll(async () => {
  realNodeFullInit = (await import('canvaskit-wasm/full')).default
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

describe('headless export leases and transient renderer cache hygiene', () => {
  test('counts active leases, resolves zero-lease waiters, and ignores duplicate or reset releases', async () => {
    expect(activeHeadlessExportLeaseCount()).toBe(0)
    await expect(waitForZeroHeadlessExportLeases()).resolves.toBeUndefined()

    const releaseOne = acquireHeadlessExportLease()
    const releaseTwo = acquireHeadlessExportLease()
    expect(activeHeadlessExportLeaseCount()).toBe(2)

    let settled = false
    const waiting = waitForZeroHeadlessExportLeases().then(() => {
      settled = true
    })
    releaseOne()
    releaseOne()
    expect(activeHeadlessExportLeaseCount()).toBe(1)
    await Promise.resolve()
    expect(settled).toBe(false)

    releaseTwo()
    await waiting
    expect(settled).toBe(true)
    expect(activeHeadlessExportLeaseCount()).toBe(0)

    const staleRelease = acquireHeadlessExportLease()
    expect(activeHeadlessExportLeaseCount()).toBe(1)
    __resetCanvasKitForTests()
    expect(activeHeadlessExportLeaseCount()).toBe(0)
    const freshRelease = acquireHeadlessExportLease()
    staleRelease()
    expect(activeHeadlessExportLeaseCount()).toBe(1)
    freshRelease()
    expect(activeHeadlessExportLeaseCount()).toBe(0)
  })

  test('destroys cachedRenderer at zero leases while deduplicating CanvasKit WASM across locateFile and sequential renders', async () => {
    let wasmInitCount = 0
    __setCanvasKitFactoryForTests(async (opts) => {
      wasmInitCount++
      return realNodeFullInit(opts)
    })

    const [ckDefault, ckLocatedA, ckLocatedB] = await Promise.all([
      getCanvasKit(),
      getCanvasKit({ locateFile: (file) => `/custom-a/${file}` }),
      getCanvasKit({ locateFile: (file) => `/custom-b/${file}` })
    ])
    expect(ckLocatedA).toBe(ckDefault)
    expect(ckLocatedB).toBe(ckDefault)
    expect(wasmInitCount).toBe(1)

    const pngBytes = makeSolidPng(ckDefault, 12)
    const hash = computeImageHash(pngBytes)
    const graph = new SceneGraph()
    const pageId = graph.getPages()[0].id
    graph.images.set(hash, pngBytes)
    const rect = graph.createNode('RECTANGLE', pageId, {
      name: 'Photo',
      x: 0,
      y: 0,
      width: 64,
      height: 64,
      fills: [
        {
          type: 'IMAGE',
          imageHash: hash,
          imageScaleMode: 'FILL',
          color: { r: 1, g: 1, b: 1, a: 1 },
          opacity: 1,
          visible: true
        }
      ]
    })

    // Standalone renders destroy SkiaRenderer as soon as active leases hit zero.
    const standaloneNodes = await headlessRenderNodes(graph, pageId, [rect.id])
    expect(Array.from(standaloneNodes!.subarray(0, PNG_MAGIC.length))).toEqual(PNG_MAGIC)
    expect(activeHeadlessExportLeaseCount()).toBe(0)
    expect(__peekHeadlessRendererForTests()).toBeNull()

    const standaloneThumb = await headlessRenderThumbnail(graph, pageId, 64, 64)
    expect(Array.from(standaloneThumb!.subarray(0, PNG_MAGIC.length))).toEqual(PNG_MAGIC)
    expect(activeHeadlessExportLeaseCount()).toBe(0)
    expect(__peekHeadlessRendererForTests()).toBeNull()
    expect(wasmInitCount).toBe(1)

    // Within an overlapping export burst, transient caches clear between renders and destroy on final release.
    const burstLease = acquireHeadlessExportLease()
    await headlessRenderNodes(graph, pageId, [rect.id])
    const renderer = __peekHeadlessRendererForTests()!
    expect(renderer).not.toBeNull()
    expect(renderer.imageCache.size).toBe(0)
    expect(renderer.nodePictureCache.size).toBe(0)
    expect(renderer.scenePicture).toBeNull()
    expect(renderer.imageMemoryGraph).toBeNull()
    expect(renderer.imageMemoryPage).toBeNull()
    burstLease()
    await vi.waitFor(() => expect(__peekHeadlessRendererForTests()).toBeNull())
    expect(renderer.isDestroyed()).toBe(true)
    expect(wasmInitCount).toBe(1)
  })

  test('retains renderer while concurrent shaping lease is active and auto-disposes once zero leases remain', async () => {
    expect(await disposeHeadlessRendererIfIdle()).toBe(false)

    const { graph, pageId } = createTextScene()
    const enteredRuntime = deferred()
    const releaseRuntime = deferred()
    const figRuntime = withFigExportRuntime(graph, undefined, async () => {
      enteredRuntime.resolve()
      await releaseRuntime.promise
    })
    await enteredRuntime.promise
    expect(activeHeadlessExportLeaseCount()).toBe(1)

    await headlessRenderThumbnail(graph, pageId, 64, 64)
    const warm = __peekHeadlessRendererForTests()
    expect(warm?.isDestroyed()).toBe(false)
    expect(await disposeHeadlessRendererIfIdle()).toBe(false)
    expect(warm!.isDestroyed()).toBe(false)

    releaseRuntime.resolve()
    await figRuntime
    expect(activeHeadlessExportLeaseCount()).toBe(0)
    await vi.waitFor(() => expect(__peekHeadlessRendererForTests()).toBeNull())
    expect(warm!.isDestroyed()).toBe(true)
    expect(await disposeHeadlessRendererIfIdle()).toBe(false)
  })

  test('nested headlessRenderThumbnail inside exportFigFile never deadlocks with disposeHeadlessRenderer', async () => {
    const { graph, pageId } = createTextScene()
    const enteredScoped = deferred()
    const resumeExport = deferred()
    const origScoped = fontManager.createScopedProvider.bind(fontManager)
    vi.spyOn(fontManager, 'createScopedProvider').mockImplementation((ck) => {
      const scoped = origScoped(ck)
      enteredScoped.resolve()
      return scoped
    })

    const origInit = (await import('@exec-studio/kiwi/fig/codec')).initCodec
    const codecMod = await import('@exec-studio/kiwi/fig/codec')
    vi.spyOn(codecMod, 'initCodec').mockImplementation(async () => {
      await enteredScoped.promise
      await resumeExport.promise
      return origInit()
    })

    const exporting = exportFigFile(graph, undefined, undefined, pageId, true)
    await enteredScoped.promise
    expect(activeHeadlessExportLeaseCount()).toBe(1)

    const disposing = disposeHeadlessRenderer()
    await Promise.resolve()
    resumeExport.resolve()

    const [figBytes] = await Promise.all([exporting, disposing])
    expect(Array.from(figBytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04])
    expect(activeHeadlessExportLeaseCount()).toBe(0)
    expect(__peekHeadlessRendererForTests()).toBeNull()
  })
})
