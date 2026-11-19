import { afterEach, expect, test, vi } from 'vitest'
import type { Surface } from 'canvaskit-wasm'
import { SkiaRenderer } from '@exec-studio/core/canvas'
import { initCanvasKit } from '@exec-studio/core/io'

import {
  createCanvasSurfaceManager,
  INACTIVE_BACKING_RELEASE_MS
} from '../src/surface/lifecycle'
import { createCanvasSurface } from '../src/surface/use'
import type { CanvasSurfaceHandle } from '../src/types'
import { createDomHarness } from './dom-harness'

const gpu = vi.hoisted(() => ({
  nextHandle: 200,
  creates: vi.fn(),
  failNext: false,
  failReuseOnly: false,
  glMock: {
    setResourceCacheLimitBytes: vi.fn(),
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
      gpu.creates(Boolean(existingContext))
      if (gpu.failNext) {
        gpu.failNext = false
        return { surface: null, glContext: null, glHandle: null, presentation: null }
      }
      if (gpu.failReuseOnly && existingContext) {
        return { surface: null, glContext: existingContext as never, glHandle: null, presentation: null }
      }
      const surface: Surface = ck.MakeSurface(
        Math.max(1, canvas.width || 400),
        Math.max(1, canvas.height || 300)
      )!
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
  gpu.nextHandle = 200
  gpu.failNext = false
  gpu.failReuseOnly = false
  gpu.creates.mockClear()
  gpu.glMock.setResourceCacheLimitBytes.mockClear()
  gpu.glMock.releaseResourcesAndAbandonContext.mockClear()
  gpu.glMock.delete.mockClear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function createVisibilityRealm(initial: DocumentVisibilityState, dpr = 1) {
  const docTarget = new EventTarget()
  const winTarget = new EventTarget()
  const frames = new Map<number, FrameRequestCallback>()
  let frameSeq = 0
  let visibility = initial
  const win = Object.assign(winTarget, {
    devicePixelRatio: dpr,
    requestAnimationFrame(cb: FrameRequestCallback) {
      frames.set(++frameSeq, cb)
      return frameSeq
    },
    cancelAnimationFrame(id: number) {
      frames.delete(id)
    }
  })
  const doc = Object.assign(docTarget, { defaultView: win })
  Object.defineProperty(doc, 'visibilityState', {
    configurable: true,
    get: () => visibility
  })
  return {
    doc: doc as unknown as Document,
    win,
    frames,
    flushFrames() {
      const pending = [...frames.values()]
      frames.clear()
      for (const cb of pending) cb(performance.now())
    },
    setVisibility(next: DocumentVisibilityState) {
      visibility = next
      docTarget.dispatchEvent(new Event('visibilitychange'))
    }
  }
}

function stubResizeObserver() {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
}

test('popout canvas stays active on child rAF and DPR when parent document hides, and suspends after 5s when its own ownerDocument hides', async () => {
  vi.useFakeTimers()
  const parentRealm = createVisibilityRealm('visible', 1)
  const popoutRealm = createVisibilityRealm('visible', 2)
  harness = createDomHarness({}, { defaultView: popoutRealm.win })
  vi.stubGlobal('document', parentRealm.doc)
  stubResizeObserver()

  const canvas = Object.assign(harness.canvas, {
    clientWidth: 600,
    clientHeight: 400,
    ownerDocument: popoutRealm.doc,
    dataset: {} as Record<string, string>,
    getContext: () => null
  })
  const ck = await initCanvasKit()
  vi.spyOn(ck, 'deleteContext').mockImplementation(() => {})
  vi.spyOn(SkiaRenderer.prototype, 'loadFonts').mockResolvedValue()
  const renderSpy = vi.spyOn(SkiaRenderer.prototype, 'renderFromEditorState')

  handle = createCanvasSurface()
  handle.mount(canvas, { ck, editor: harness.editor, colorSpace: 'srgb' })

  const renderer = harness.editor.renderer!
  expect([canvas.width, canvas.height]).toEqual([1200, 800])
  expect(renderer.dpr).toBe(2)
  expect(canvas.dataset.ready).toBe('1')

  renderSpy.mockClear()
  parentRealm.setVisibility('hidden')
  vi.advanceTimersByTime(INACTIVE_BACKING_RELEASE_MS * 2)

  expect(renderer.surfaceReleased).toBe(false)
  expect(canvas.dataset.ready).toBe('1')
  expect([canvas.width, canvas.height]).toEqual([1200, 800])

  harness.editor.requestRender()
  expect(harness.frames.size).toBe(0)
  expect(popoutRealm.frames.size).toBe(1)
  popoutRealm.flushFrames()
  expect(renderSpy).toHaveBeenCalledOnce()
  expect(renderer.dpr).toBe(2)

  popoutRealm.setVisibility('hidden')
  vi.advanceTimersByTime(INACTIVE_BACKING_RELEASE_MS - 1)
  harness.editor.requestRender()
  expect(popoutRealm.frames.size).toBe(0)
  expect(renderer.surfaceReleased).toBe(false)

  vi.advanceTimersByTime(1)
  expect(renderer.surfaceReleased).toBe(true)
  expect(canvas.dataset.ready).toBeUndefined()
  expect([canvas.width, canvas.height]).toEqual([1, 1])

  // Waking popout while parent document remains hidden restores popout backing and rAF.
  popoutRealm.setVisibility('visible')
  expect(renderer.surfaceReleased).toBe(false)
  expect(canvas.dataset.ready).toBe('1')
  expect([canvas.width, canvas.height]).toEqual([1200, 800])
  expect(popoutRealm.frames.size).toBe(1)
  popoutRealm.flushFrames()
  expect(renderSpy).toHaveBeenCalledTimes(2)
})

test('clears dataset.ready on suspend and failed wake, wakes after direct suspend + setVisible(true), and reuses SkiaRenderer on resize fallback', async () => {
  harness = createDomHarness()
  const realm = createVisibilityRealm('visible', 1)
  vi.stubGlobal('document', realm.doc)
  stubResizeObserver()

  const canvas = Object.assign(harness.canvas, {
    dataset: {} as Record<string, string>,
    getContext: () => null
  })
  const ck = await initCanvasKit()
  vi.spyOn(ck, 'deleteContext').mockImplementation(() => {})
  const loadFonts = vi.spyOn(SkiaRenderer.prototype, 'loadFonts').mockResolvedValue()

  let destroyed = false
  const manager = createCanvasSurfaceManager({
    editor: harness.editor,
    canvasRef: { value: canvas },
    options: { visible: true },
    getCanvasKit: () => ck,
    isDestroyed: () => destroyed,
    shouldShowRulers: () => false
  })
  try {
    manager.createSurface(canvas, { reloadFonts: true })
    const initialRenderer = manager.getRenderer()!
    expect(canvas.dataset.ready).toBe('1')
    expect(loadFonts).toHaveBeenCalledOnce()

    // Direct suspend clears dataset.ready; setVisible(true) wakes even though visibility was already true.
    manager.suspend()
    expect(canvas.dataset.ready).toBeUndefined()

    gpu.failNext = true
    manager.setVisible(true)
    expect(canvas.dataset.surfaceError).toBe('webgl')
    expect(canvas.dataset.ready).toBeUndefined()

    // Subsequent resize recovers the surface, sets dataset.ready, and keeps rAF alive.
    manager.resizeCanvas(canvas)
    expect(canvas.dataset.surfaceError).toBeUndefined()
    expect(canvas.dataset.ready).toBe('1')
    expect(manager.getRenderer()).toBe(initialRenderer)

    const renderSpy = vi.spyOn(SkiaRenderer.prototype, 'renderFromEditorState')
    renderSpy.mockClear()
    manager.markDirty()
    expect(harness.frames.size).toBe(1)
    harness.flushFrames()
    expect(renderSpy).toHaveBeenCalledOnce()

    // Resize fallback when reusing context fails preserves SkiaRenderer instead of destroying it first.
    gpu.failReuseOnly = true
    Object.assign(canvas, { clientWidth: 960 })
    manager.resizeCanvas(canvas)
    expect(manager.getRenderer()).toBe(initialRenderer)
    expect(initialRenderer.isDestroyed()).toBe(false)
    expect(initialRenderer.surfaceReleased).toBe(false)
    expect(canvas.dataset.ready).toBe('1')
    expect(loadFonts).toHaveBeenCalledOnce()
  } finally {
    destroyed = true
    manager.destroy()
  }
})

test('rebinds visibility from hidden parent document when canvasRef attaches later to a visible popout canvas', async () => {
  const parentRealm = createVisibilityRealm('hidden', 1)
  const popoutRealm = createVisibilityRealm('visible', 2)
  harness = createDomHarness({}, { defaultView: popoutRealm.win })
  vi.stubGlobal('document', parentRealm.doc)
  const canvas = Object.assign(harness.canvas, {
    ownerDocument: popoutRealm.doc,
    dataset: {} as Record<string, string>,
    getContext: () => null
  })
  const ck = await initCanvasKit()
  vi.spyOn(ck, 'deleteContext').mockImplementation(() => {})
  vi.spyOn(SkiaRenderer.prototype, 'loadFonts').mockResolvedValue()
  const canvasRef: { value: HTMLCanvasElement | null } = { value: null }
  let destroyed = false
  const manager = createCanvasSurfaceManager({
    editor: harness.editor,
    canvasRef,
    options: { visible: true },
    getCanvasKit: () => ck,
    isDestroyed: () => destroyed,
    shouldShowRulers: () => false
  })
  try {
    canvasRef.value = canvas
    manager.createSurface(canvas, { reloadFonts: true })
    expect(manager.getRenderer()).not.toBeNull()
    expect(canvas.dataset.ready).toBe('1')
  } finally {
    destroyed = true
    manager.destroy()
  }
})
