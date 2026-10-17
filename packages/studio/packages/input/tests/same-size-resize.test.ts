import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterEach, expect, test, vi } from 'vitest'
import { initCanvasKit } from '@exec-studio/core/io'
import { SkiaRenderer } from '@exec-studio/core/canvas'
import { createCanvasSurfaceManager } from '../src/surface/lifecycle'
import { observeCanvasResize } from '../src/surface/resize-observer'
import { createDomHarness } from './dom-harness'

const gpu = vi.hoisted(() => ({ creates: vi.fn(), wideGamut: false }))
// Exercise browser DPR with actual CanvasKit software rendering. Only unavailable
// WebGL allocation and display capability detection are replaced at their boundary.
vi.mock('@exec-studio/core/constants', async (importOriginal) => ({
  ...await importOriginal<typeof import('@exec-studio/core/constants')>(), IS_BROWSER: true
}))
vi.mock('../src/surface/color-space', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/surface/color-space')>(),
  supportsWideGamutPresentation: () => gpu.wideGamut
}))
vi.mock('../src/surface/gl-surface', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/surface/gl-surface')>(),
  makeGLSurface(ck: Awaited<ReturnType<typeof initCanvasKit>>, canvas: HTMLCanvasElement,
    _options: unknown, _context: unknown, colorSpace: string) {
    gpu.creates()
    return {
      surface: ck.MakeSurface(canvas.width, canvas.height), glContext: null, glHandle: null,
      presentation: colorSpace === 'display-p3' && gpu.wideGamut ? 'display-p3' : 'srgb'
    }
  }
}))

let active: { dispose(): void } | null = null
afterEach(() => {
  active?.dispose()
  active = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  gpu.creates.mockClear()
  gpu.wideGamut = false
})

async function mount() {
  const harness = createDomHarness()
  // Real native font handles on presentation recreation; acquisition and browser
  // registration use bounded existing fixture bytes, with no network or DOM font API.
  const bytes = await readFile(new URL('../../core/assets/Inter-Regular.ttf', import.meta.url))
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(bytes))))
  vi.stubGlobal('FontFace', class { load() { return Promise.resolve(this) } })
  vi.stubGlobal('document', { fonts: new Set() })
  const canvas = Object.assign(harness.canvas, { dataset: {}, getContext: () => null })
  const observer = { notify: () => {}, disconnects: 0 }
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observer.notify = callback }
    observe() {}
    disconnect() { observer.disconnects++ }
  })
  const ck = await initCanvasKit()
  let retired = false
  const resized = vi.fn()
  const manager = createCanvasSurfaceManager({
    editor: harness.editor, canvasRef: { value: canvas },
    options: { onViewportResize: resized }, getCanvasKit: () => ck,
    isDestroyed: () => retired, shouldShowRulers: () => false
  })
  const stopResize = observeCanvasResize({
    canvasRef: { value: canvas }, getCanvasKitValue: () => retired ? null : ck,
    resizeCanvas: manager.resizeCanvas
  })
  const page = harness.editor.state.currentPageId
  harness.editor.graph.createNode('RECTANGLE', page, {
    x: 100, y: 100, width: 80, height: 60,
    fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.2, g: 0.4, b: 0.7, a: 1 } }]
  })
  manager.createSurface(canvas)
  manager.renderNow()
  let released = false
  const dispose = () => {
    if (released) return
    released = retired = true
    stopResize()
    manager.destroy()
    harness.dispose()
  }
  const mounted = { harness, canvas, observer, resized, manager, dispose }
  active = mounted
  return mounted
}

function pixels(renderer: SkiaRenderer) {
  const image = renderer.surface.makeImageSnapshot()
  try {
    const bytes = image.readPixels(0, 0, {
      width: image.width(), height: image.height(), colorType: renderer.ck.ColorType.RGBA_8888,
      alphaType: renderer.ck.AlphaType.Unpremul, colorSpace: renderer.ck.ColorSpace.SRGB
    })!
    return createHash('sha256').update(bytes).digest('hex')
  } finally { image.delete() }
}

test('same measured CSS, DPR and backing dimensions preserve the actual surface and picture', async () => {
  const f = await mount()
  const renderer = f.manager.getRenderer()!
  const surface = renderer.surface
  const picture = renderer.scenePicture!
  const beforePixels = pixels(renderer)
  const replace = vi.spyOn(renderer, 'replaceSurface')
  f.resized.mockClear()
  expect(gpu.creates).toHaveBeenCalledOnce()
  f.observer.notify()
  f.observer.notify()
  f.harness.flushFrames()
  // Actual owning RED: the original observer path reallocates once despite equality.
  expect.soft(gpu.creates).toHaveBeenCalledOnce()
  expect.soft(replace).not.toHaveBeenCalled()
  expect.soft(renderer.surface).toBe(surface)
  expect.soft(surface.isDeleted()).toBe(false)
  expect.soft(picture.isDeleted()).toBe(false)
  expect(pixels(renderer)).toBe(beforePixels)
  expect.soft(f.resized).not.toHaveBeenCalled()
})

test('changed CSS dimensions still report and coalesce at unchanged pan and zoom', async () => {
  const f = await mount()
  const { panX, panY, zoom } = f.harness.editor.state
  expect(f.resized).toHaveBeenCalledWith(1200, 800)
  f.resized.mockClear()
  Object.assign(f.canvas, { clientWidth: 900 })
  f.observer.notify()
  f.harness.flushFrames()
  expect(f.resized).toHaveBeenCalledExactlyOnceWith(900, 800)
  f.resized.mockClear()
  Object.assign(f.canvas, { clientWidth: 700 })
  f.observer.notify()
  f.observer.notify()
  f.harness.flushFrames()
  expect(f.resized).toHaveBeenCalledExactlyOnceWith(700, 800)
  expect([f.harness.editor.state.panX, f.harness.editor.state.panY, f.harness.editor.state.zoom])
    .toEqual([panX, panY, zoom])
  expect(gpu.creates).toHaveBeenCalledTimes(3)
})

test('a different same-size canvas retains the original resize argument semantics', async () => {
  const f = await mount()
  const renderer = f.manager.getRenderer()!
  const preceding = renderer.surface
  const replacement = {
    clientWidth: f.canvas.clientWidth, clientHeight: f.canvas.clientHeight,
    width: f.canvas.width, height: f.canvas.height, dataset: {}, getContext: () => null
  } as unknown as HTMLCanvasElement
  f.resized.mockClear()
  f.manager.resizeCanvas(replacement)
  expect(gpu.creates).toHaveBeenCalledTimes(2)
  expect(renderer.surface).not.toBe(preceding)
  expect(preceding.isDeleted()).toBe(true)
  expect(f.resized).toHaveBeenCalledExactlyOnceWith(1200, 800)
})

test('inverse CSS and DPR changes report a new viewport even at identical backing dimensions', async () => {
  const f = await mount()
  const baked = [f.canvas.width, f.canvas.height]
  f.resized.mockClear()
  Object.assign(f.canvas, { clientWidth: 600, clientHeight: 400 })
  Object.assign(f.harness.windowTarget, { devicePixelRatio: 2 })
  f.observer.notify()
  f.harness.flushFrames()
  expect([f.canvas.width, f.canvas.height]).toEqual(baked)
  expect(f.resized).toHaveBeenCalledExactlyOnceWith(600, 400)
  expect(gpu.creates).toHaveBeenCalledTimes(2)
})

test('DPR alone recreates the backing at unchanged CSS dimensions', async () => {
  const f = await mount()
  Object.assign(f.harness.windowTarget, { devicePixelRatio: 1.5 })
  f.observer.notify()
  f.harness.flushFrames()
  expect([f.canvas.width, f.canvas.height]).toEqual([1800, 1200])
  expect(f.resized.mock.lastCall).toEqual([1200, 800])
  expect(gpu.creates).toHaveBeenCalledTimes(2)
})

test('external backing drift is repaired rather than hidden by unchanged CSS and DPR', async () => {
  const f = await mount()
  f.canvas.width = 200
  f.observer.notify()
  f.harness.flushFrames()
  expect([f.canvas.width, f.canvas.height]).toEqual([1200, 800])
  expect(gpu.creates).toHaveBeenCalledTimes(2)
})

test('same-size document presentation changes retain the existing refresh owner', async () => {
  const f = await mount()
  const preceding = f.manager.getRenderer()!
  const loading = vi.spyOn(SkiaRenderer.prototype, 'loadFonts')
  gpu.wideGamut = true
  f.harness.editor.setDocumentColorSpace('display-p3')
  await Promise.all(loading.mock.results.map(result => result.value))
  f.harness.flushFrames()
  expect(f.manager.getPresentation()).toBe('display-p3')
  expect(f.manager.getRenderer()).not.toBe(preceding)
  expect(preceding.destroyed).toBe(true)
  const creates = gpu.creates.mock.calls.length
  expect(creates).toBe(2)
  f.observer.notify()
  f.harness.flushFrames()
  expect(gpu.creates).toHaveBeenCalledTimes(creates)
})

test('retirement disconnects the observer and cancels pending or late resizing', async () => {
  const f = await mount()
  const renderer = f.manager.getRenderer()!
  Object.assign(f.canvas, { clientWidth: 900 })
  f.observer.notify()
  const before = gpu.creates.mock.calls.length
  f.dispose()
  f.observer.notify()
  f.harness.flushFrames()
  expect(gpu.creates).toHaveBeenCalledTimes(before)
  expect(f.observer.disconnects).toBe(1)
  expect(renderer.destroyed).toBe(true)
  expect(renderer.surface.isDeleted()).toBe(true)
})
