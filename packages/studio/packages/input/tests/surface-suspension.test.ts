import { afterEach, expect, test, vi } from 'vitest'
import type { Surface } from 'canvaskit-wasm'
import { SkiaRenderer } from '@exec-studio/core/canvas'
import { createEditor } from '@exec-studio/core/editor'
import { initCanvasKit } from '@exec-studio/core/io'

import {
  createCanvasSurfaceManager,
  INACTIVE_BACKING_RELEASE_MS
} from '../src/surface/lifecycle'
import { createCanvasRenderLoop } from '../src/surface/render-loop'
import { createCanvasSurface } from '../src/surface/use'
import type { CanvasSurfaceHandle } from '../src/types'
import { createDomHarness } from './dom-harness'

const gpu = vi.hoisted(() => ({
  nextHandle: 100,
  creates: vi.fn(),
  surfaces: [] as Surface[],
  glMock: {
    limit: 96 * 1024 * 1024,
    getResourceCacheLimitBytes: vi.fn(() => gpu.glMock.limit),
    setResourceCacheLimitBytes: vi.fn((bytes: number) => {
      gpu.glMock.limit = bytes
    }),
    releaseResourcesAndAbandonContext: vi.fn(),
    delete: vi.fn()
  }
}))

vi.mock('../src/surface/gl-surface', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/surface/gl-surface')>()
  return {
    ...original,
    makeGLSurface(
      ck: Awaited<ReturnType<typeof initCanvasKit>>,
      canvas: HTMLCanvasElement,
      _opts: unknown,
      existingContext: unknown
    ) {
      gpu.creates()
      const surface = ck.MakeSurface(Math.max(1, canvas.width || 400), Math.max(1, canvas.height || 300))!
      gpu.surfaces.push(surface)
      return {
        surface,
        glContext: gpu.glMock as unknown as ReturnType<typeof ck.MakeGrContext>,
        glHandle: existingContext ? null : ++gpu.nextHandle,
        presentation: 'srgb' as const
      }
    }
  }
})

let harness: ReturnType<typeof createDomHarness> | null = null
let handle: CanvasSurfaceHandle | null = null

afterEach(() => {
  handle?.unmount()
  harness?.dispose()
  handle = null
  harness = null
  gpu.nextHandle = 100
  gpu.surfaces.length = 0
  gpu.creates.mockClear()
  gpu.glMock.limit = 96 * 1024 * 1024
  gpu.glMock.getResourceCacheLimitBytes.mockClear()
  gpu.glMock.setResourceCacheLimitBytes.mockClear()
  gpu.glMock.releaseResourcesAndAbandonContext.mockClear()
  gpu.glMock.delete.mockClear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function stubDocumentVisibility(initial: DocumentVisibilityState) {
  const docTarget = new EventTarget()
  let state: DocumentVisibilityState = initial
  Object.defineProperty(docTarget, 'visibilityState', {
    configurable: true,
    get: () => state
  })
  vi.stubGlobal('document', docTarget)
  return {
    setVisibility(next: DocumentVisibilityState) {
      state = next
      docTarget.dispatchEvent(new Event('visibilitychange'))
    }
  }
}

function stubResizeObserver() {
  const observer = { notify: () => {} }
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        observer.notify = cb
      }
      observe() {}
      disconnect() {}
    }
  )
  return observer
}

test('render loop queues zero rAF callbacks while shouldSuspendRender is true and renders dirty state on unhide', () => {
  harness = createDomHarness()
  let suspended = true
  const renderNow = vi.fn()
  const loop = createCanvasRenderLoop(harness.editor, renderNow, {
    shouldSuspendRender: () => suspended
  })

  loop.markDirty()
  harness.editor.requestRender()
  harness.editor.pan(12, 6)
  expect(harness.frames.size).toBe(0)
  expect(renderNow).not.toHaveBeenCalled()

  suspended = false
  loop.markDirty()
  expect(harness.frames.size).toBe(1)
  harness.flushFrames()
  expect(renderNow).toHaveBeenCalledOnce()
  loop.pause()
})

test('hidden < 5,000ms pauses rAF without releasing WebGL/Skia backing and renders dirty state on unhide', async () => {
  vi.useFakeTimers()
  expect(INACTIVE_BACKING_RELEASE_MS).toBe(5_000)
  harness = createDomHarness()
  const visibility = stubDocumentVisibility('visible')
  stubResizeObserver()
  const canvas = Object.assign(harness.canvas, { dataset: {}, getContext: () => null })
  const ck = await initCanvasKit()
  const deleteContext = vi.spyOn(ck, 'deleteContext').mockImplementation(() => {})
  vi.spyOn(SkiaRenderer.prototype, 'loadFonts').mockResolvedValue()
  handle = createCanvasSurface()

  handle.mount(canvas, { ck, editor: harness.editor, colorSpace: 'srgb' })
  const renderer = harness.editor.renderer!
  const initialSurface = renderer.surface
  expect(gpu.creates).toHaveBeenCalledOnce()
  expect(renderer.scenePicture).not.toBeNull()

  const renderSpy = vi.spyOn(SkiaRenderer.prototype, 'renderFromEditorState')
  renderSpy.mockClear()

  visibility.setVisibility('hidden')
  vi.advanceTimersByTime(INACTIVE_BACKING_RELEASE_MS - 1)
  harness.editor.requestRender()
  handle.requestRender()
  expect(harness.frames.size).toBe(0)
  expect(initialSurface.isDeleted()).toBe(false)
  expect(renderer.surfaceReleased).toBe(false)
  expect(gpu.glMock.delete).not.toHaveBeenCalled()
  expect(deleteContext).not.toHaveBeenCalled()
  expect([canvas.width, canvas.height]).toEqual([1200, 800])

  visibility.setVisibility('visible')
  expect(harness.frames.size).toBe(1)
  harness.flushFrames()
  expect(renderSpy).toHaveBeenCalledOnce()
  expect(gpu.creates).toHaveBeenCalledOnce()

  vi.advanceTimersByTime(INACTIVE_BACKING_RELEASE_MS)
  expect(initialSurface.isDeleted()).toBe(false)
})

test('hidden >= 5,000ms (document hidden and setVisible) releases Skia + WebGL backing to 1x1 and resumes or unmounts cleanly', async () => {
  vi.useFakeTimers()
  harness = createDomHarness()
  const visibility = stubDocumentVisibility('visible')
  const observer = stubResizeObserver()
  const canvas = Object.assign(harness.canvas, { dataset: {}, getContext: () => null })
  const ck = await initCanvasKit()
  const deleteContext = vi.spyOn(ck, 'deleteContext').mockImplementation(() => {})
  const loadFonts = vi.spyOn(SkiaRenderer.prototype, 'loadFonts').mockResolvedValue()
  const releaseSpy = vi.spyOn(SkiaRenderer.prototype, 'releaseSurfaceBacking')
  handle = createCanvasSurface()

  handle.mount(canvas, { ck, editor: harness.editor, colorSpace: 'srgb' })
  const renderer = harness.editor.renderer!
  const surface1 = renderer.surface
  const delete1 = vi.spyOn(surface1, 'delete')

  visibility.setVisibility('hidden')
  vi.advanceTimersByTime(INACTIVE_BACKING_RELEASE_MS)

  expect(releaseSpy).toHaveBeenCalledOnce()
  expect(delete1).toHaveBeenCalledOnce()
  expect(surface1.isDeleted()).toBe(true)
  expect(renderer.surfaceReleased).toBe(true)
  expect(gpu.glMock.setResourceCacheLimitBytes).toHaveBeenCalledWith(0)
  expect(gpu.glMock.releaseResourcesAndAbandonContext).toHaveBeenCalledOnce()
  expect(gpu.glMock.delete).toHaveBeenCalledOnce()
  expect(deleteContext).toHaveBeenCalledWith(101)
  expect([canvas.width, canvas.height]).toEqual([1, 1])

  // Resize and color-space updates while suspended allocate zero WebGL surfaces.
  Object.assign(canvas, { clientWidth: 960 })
  observer.notify()
  harness.flushFrames()
  harness.editor.setDocumentColorSpace('display-p3')
  expect(gpu.creates).toHaveBeenCalledOnce()

  visibility.setVisibility('visible')
  expect(gpu.creates).toHaveBeenCalledTimes(2)
  expect(delete1).toHaveBeenCalledOnce()
  expect(loadFonts).toHaveBeenCalledOnce()
  expect(harness.editor.renderer).toBe(renderer)
  expect([canvas.width, canvas.height]).toEqual([960, 800])
  harness.flushFrames()
  expect(renderer.scenePicture).not.toBeNull()

  const surface2 = renderer.surface
  const delete2 = vi.spyOn(surface2, 'delete')
  harness.editor.requestRender()
  expect(harness.frames.size).toBe(1)
  harness.flushFrames()

  // Per-surface setVisible(false) follows the same 5,000ms delayed full release.
  handle.setVisible!(false)
  vi.advanceTimersByTime(INACTIVE_BACKING_RELEASE_MS - 1)
  expect(surface2.isDeleted()).toBe(false)
  vi.advanceTimersByTime(1)
  expect(delete2).toHaveBeenCalledOnce()
  expect(deleteContext).toHaveBeenCalledWith(102)
  expect([canvas.width, canvas.height]).toEqual([1, 1])

  // Destroying while suspended does not double-delete the released Surface.
  handle.unmount()
  handle = null
  expect(delete2).toHaveBeenCalledOnce()
  expect(renderer.isDestroyed()).toBe(true)
  expect(harness.editor.renderer).toBeNull()
})

test('mounting while hidden (document hidden or visible: false) allocates zero WebGL surfaces until unhidden', async () => {
  harness = createDomHarness()
  const visibility = stubDocumentVisibility('hidden')
  const observer = stubResizeObserver()
  const canvas = Object.assign(harness.canvas, { dataset: {}, getContext: () => null })
  const ck = await initCanvasKit()
  vi.spyOn(ck, 'deleteContext').mockImplementation(() => {})
  vi.spyOn(SkiaRenderer.prototype, 'loadFonts').mockResolvedValue()
  const editor = createEditor()
  handle = createCanvasSurface()

  handle.mount(canvas, { ck, editor, colorSpace: 'srgb' })
  Object.assign(canvas, { clientWidth: 900 })
  observer.notify()
  harness.flushFrames()
  editor.setDocumentColorSpace('display-p3')
  expect(gpu.creates).not.toHaveBeenCalled()
  expect(editor.renderer).toBeNull()

  visibility.setVisibility('visible')
  harness.flushFrames()
  expect(gpu.creates).toHaveBeenCalledOnce()
  expect(editor.renderer?.scenePicture).not.toBeNull()

  // Manager-level hidden mount with options.visible = false + direct resizeCanvas check.
  let destroyed = false
  const manager = createCanvasSurfaceManager({
    editor,
    canvasRef: { value: canvas },
    options: { visible: false },
    getCanvasKit: () => ck,
    isDestroyed: () => destroyed,
    shouldShowRulers: () => false
  })
  manager.createSurface(canvas)
  manager.resizeCanvas(canvas)
  expect(gpu.creates).toHaveBeenCalledOnce()
  manager.setVisible(true)
  harness.flushFrames()
  expect(gpu.creates).toHaveBeenCalledTimes(2)
  destroyed = true
  manager.destroy()
  editor.dispose()
})
