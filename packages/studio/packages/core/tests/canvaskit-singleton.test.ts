import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { CanvasKit, CanvasKitInitOptions, TypefaceFontProvider } from 'canvaskit-wasm'
import { SceneGraph, type SceneNode } from '@exec-studio/scene-graph'
import { SkiaRenderer } from '#core/canvas/renderer'
import { withFigExportRuntime } from '#core/canvas/text/shape'
import {
  __resetCanvasKitForTests,
  __setCanvasKitFactoryForTests,
  getCanvasKit,
  type CanvasKitTarget
} from '#core/canvaskit'
import { exportFigFile, parseFigFile } from '#core/io/formats/fig'
import {
  __peekHeadlessRendererForTests,
  disposeHeadlessRenderer,
  headlessRenderNodes,
  headlessRenderThumbnail,
  initCanvasKit
} from '#core/io/formats/raster/headless'
import { fontManager } from '#core/text/fonts'

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
let realNodeFullInit: (opts?: CanvasKitInitOptions) => Promise<CanvasKit>

function expectPng(bytes: Uint8Array | null): void {
  expect(bytes).not.toBeNull()
  expect(Array.from(bytes!.subarray(0, PNG_MAGIC.length))).toEqual(PNG_MAGIC)
}

function createSampleScene(): { graph: SceneGraph; pageId: string; frameId: string; textNode: SceneNode } {
  const graph = new SceneGraph()
  const pageId = graph.getPages()[0].id
  const frame = graph.createNode('FRAME', pageId, { name: 'Card', x: 0, y: 0, width: 240, height: 120 })
  const textNode = graph.createNode('TEXT', frame.id, {
    name: 'Label',
    x: 16,
    y: 16,
    width: 200,
    height: 32,
    fontFamily: 'Inter',
    fontSize: 16,
    lineHeight: 22,
    text: 'Shared CanvasKit singleton'
  })
  return { graph, pageId, frameId: frame.id, textNode }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  return { promise: new Promise<T>((res) => { resolve = res }), resolve }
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

describe('CanvasKit single-flight singleton and export concurrency', () => {
  test('initializes Node canvaskit-wasm/full once across concurrent shaping, .fig, and raster exports', async () => {
    let factoryInitCount = 0
    const targets: CanvasKitTarget[] = []
    let locatedWasm = ''
    __setCanvasKitFactoryForTests(async (opts, target) => {
      factoryInitCount++
      targets.push(target)
      locatedWasm = opts.locateFile?.('canvaskit.wasm') ?? ''
      return realNodeFullInit(opts)
    })

    const { graph, pageId, frameId, textNode } = createSampleScene()
    const [ckA, ckB, shaped, figBytes, nodePng, thumbPng] = await Promise.all([
      getCanvasKit(),
      initCanvasKit(),
      withFigExportRuntime(graph, undefined, async (runtime) => runtime.shapeText(textNode)),
      exportFigFile(graph, undefined, undefined, pageId, true),
      headlessRenderNodes(graph, pageId, [frameId]),
      headlessRenderThumbnail(graph, pageId, 128, 128)
    ])

    expect(factoryInitCount).toBe(1)
    expect(targets).toEqual(['node'])
    expect(locatedWasm.replaceAll('\\', '/')).toMatch(/canvaskit-wasm\/bin\/full\/canvaskit\.wasm$/)
    expect(ckA).toBe(ckB)
    expect(shaped?.glyphs.length).toBeGreaterThan(0)
    expect(Array.from(figBytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04])
    const parsedFig = await parseFigFile(new Uint8Array(figBytes).buffer)
    expect([...parsedFig.nodes.values()].some((node) => node.type === 'TEXT' && node.text === 'Shared CanvasKit singleton')).toBe(true)
    expectPng(nodePng)
    expectPng(thumbPng)
  })

  test('clears the cached Node promise after a transient factory failure so retries succeed', async () => {
    let attempts = 0
    __setCanvasKitFactoryForTests(async (opts) => {
      if (++attempts === 1) throw new Error('transient wasm failure')
      return realNodeFullInit(opts)
    })

    const failed = await Promise.allSettled([getCanvasKit(), initCanvasKit()])
    expect(attempts).toBe(1)
    expect(failed[0]).toMatchObject({ status: 'rejected', reason: { message: 'transient wasm failure' } })
    expect(failed[1]).toMatchObject({ status: 'rejected', reason: { message: 'transient wasm failure' } })

    const [recoveredA, recoveredB] = await Promise.all([getCanvasKit(), initCanvasKit()])
    expect(attempts).toBe(2)
    expect(recoveredA).toBe(recoveredB)
  })

  test('waits for active render leases before disposing cachedRenderer and recreates cleanly afterwards', async () => {
    const { graph, pageId, frameId } = createSampleScene()
    const enteredPrepare = deferred()
    const allowFinish = deferred()
    const origPrepare = SkiaRenderer.prototype.prepareForExport
    let interceptOnce = true

    const seenRenderers: SkiaRenderer[] = []
    vi.spyOn(SkiaRenderer.prototype, 'prepareForExport').mockImplementation(async function (this: SkiaRenderer, g, p, ids) {
      seenRenderers.push(this)
      if (interceptOnce) {
        interceptOnce = false
        enteredPrepare.resolve()
        await allowFinish.promise
      }
      return origPrepare.call(this, g, p, ids)
    })

    const firstRender = headlessRenderNodes(graph, pageId, [frameId])
    await enteredPrepare.promise
    const firstRenderer = __peekHeadlessRendererForTests()
    expect(firstRenderer?.isDestroyed()).toBe(false)

    const disposing = disposeHeadlessRenderer()
    for (let turn = 0; turn < 5; turn++) await Promise.resolve()
    expect(firstRenderer!.isDestroyed()).toBe(false)
    expect(__peekHeadlessRendererForTests()).toBe(firstRenderer)

    allowFinish.resolve()
    expectPng(await firstRender)
    await disposing
    expect(firstRenderer!.isDestroyed()).toBe(true)
    expect(__peekHeadlessRendererForTests()).toBeNull()

    expectPng(await headlessRenderNodes(graph, pageId, [frameId]))
    expect(seenRenderers).toHaveLength(2)
    const secondRenderer = seenRenderers[1]
    expect(secondRenderer).not.toBe(firstRenderer)
    expect(secondRenderer.isDestroyed()).toBe(true)
    expect(__peekHeadlessRendererForTests()).toBeNull()
  })

  test('isolates scoped TypefaceFontProviders across concurrent .fig exports and active SkiaRenderer', async () => {
    const ck = await getCanvasKit()
    const surface = ck.MakeSurface(16, 16)
    if (!surface) throw new Error('Expected 16x16 surface')
    const liveRenderer = new SkiaRenderer(ck, surface)
    await liveRenderer.loadFonts()
    const liveProvider = liveRenderer.fontProvider!
    expect(fontManager.providerFor(ck)).toBe(liveProvider)

    const createdProviders: TypefaceFontProvider[] = []
    const origMake = ck.TypefaceFontProvider.Make.bind(ck.TypefaceFontProvider)
    vi.spyOn(ck.TypefaceFontProvider, 'Make').mockImplementation(() => {
      const provider = origMake()
      createdProviders.push(provider)
      return provider
    })

    const { graph, textNode } = createSampleScene()
    const bothEntered = deferred()
    const releaseFirst = deferred()
    const firstDisposed = deferred()
    let entered = 0

    const exportOne = withFigExportRuntime(graph, ck, async (runtime) => {
      if (++entered === 2) bothEntered.resolve()
      await bothEntered.promise
      await releaseFirst.promise
      return runtime.shapeText(textNode)
    }).finally(() => firstDisposed.resolve())

    const exportTwo = withFigExportRuntime(graph, ck, async (runtime) => {
      if (++entered === 2) bothEntered.resolve()
      await bothEntered.promise
      await firstDisposed.promise
      expect(createdProviders[0].isDeleted()).toBe(true)
      expect(createdProviders[1].isDeleted()).toBe(false)
      expect(liveProvider.isDeleted()).toBe(false)
      liveRenderer.destroy()
      expect(liveProvider.isDeleted()).toBe(true)
      return runtime.shapeText(textNode)
    })

    await bothEntered.promise
    expect(createdProviders).toHaveLength(2)
    expect(fontManager.providerFor(ck)).toBe(liveProvider)
    releaseFirst.resolve()

    const [shapedOne, shapedTwo] = await Promise.all([exportOne, exportTwo])
    expect(shapedOne?.glyphs.length).toBeGreaterThan(0)
    expect(shapedTwo?.glyphs.length).toBeGreaterThan(0)
    expect(createdProviders[1].isDeleted()).toBe(true)
  })

  test('resolves /studio/canvaskit.wasm in browser mode with retry and zero top-level Node built-ins', async () => {
    const source = await readFile(new URL('../src/canvaskit.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/^\s*import\s+CanvasKitInit/m)
    expect(source).not.toMatch(/^\s*import\s+.*from\s+['"]node:/m)

    const fakeBrowserCk = { name: 'browser-ck' } as unknown as CanvasKit
    let browserCalls = 0
    const seenTargets: CanvasKitTarget[] = []
    const seenPaths: string[] = []
    __setCanvasKitFactoryForTests(
      async (opts, target) => {
        seenTargets.push(target)
        seenPaths.push(opts.locateFile?.('canvaskit.wasm') ?? '')
        if (++browserCalls === 1) throw new Error('network hiccup')
        return fakeBrowserCk
      },
      { isBrowser: true }
    )

    await expect(getCanvasKit()).rejects.toThrow('network hiccup')
    const [resA, resB, resCustom] = await Promise.all([
      getCanvasKit({ locateFile: (file) => `/custom/${file}` }),
      getCanvasKit({ locateFile: (file) => `/ignored/${file}` }),
      getCanvasKit()
    ])
    expect(resA).toBe(fakeBrowserCk)
    expect(resB).toBe(fakeBrowserCk)
    expect(resCustom).toBe(fakeBrowserCk)
    expect(browserCalls).toBe(2)
    expect(seenTargets).toEqual(['browser', 'browser'])
    expect(seenPaths).toEqual(['/studio/canvaskit.wasm', '/custom/canvaskit.wasm'])

    __resetCanvasKitForTests()
    let nodeCalls = 0
    const nodeTargets: CanvasKitTarget[] = []
    __setCanvasKitFactoryForTests(async (opts, target) => {
      nodeCalls++
      nodeTargets.push(target)
      return realNodeFullInit(opts)
    })
    const [nodeA, nodeB] = await Promise.all([
      getCanvasKit({ locateFile: (file) => `/browser-only/${file}` }),
      getCanvasKit()
    ])
    expect(nodeA).toBe(nodeB)
    expect(nodeCalls).toBe(1)
    expect(nodeTargets).toEqual(['node'])
  })
})
