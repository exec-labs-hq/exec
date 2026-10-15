import { afterEach, expect, test, vi } from 'vitest'
import type { CanvasKit } from 'canvaskit-wasm'
import { makeGLSurface, releaseWebGLContext } from '../src/surface/gl-surface'

// Node has no WebGL allocation. Replace that boundary only: installed CanvasKit
// GetWebGLContext/MakeGrContext select ck.ctx, while deleteContext unregisters
// its table entry without clearing ck.ctx (bin/canvaskit.js:13-15,191).
// The production surface wrapper, presentation rules and release helper are real.
function canvasFixture(refusePresentation = false) {
  const canvas = {
    width: 400, height: 300,
    getContext: (kind: string) => kind === 'webgl2' ? buffer : null
  } as unknown as HTMLCanvasElement
  let colorSpace = refusePresentation ? 'display-p3' : 'srgb'
  const buffer = {
    canvas,
    get drawingBufferColorSpace() { return colorSpace },
    set drawingBufferColorSpace(value: string) {
      if (!refusePresentation) colorSpace = value
    }
  }
  return { canvas, buffer }
}

function kitFixture() {
  type Buffer = ReturnType<typeof canvasFixture>['buffer']
  const contexts = new Map<number, Buffer>()
  const handles = new Map<HTMLCanvasElement, number>()
  const failGrContext = new Set<Buffer>()
  const parking = canvasFixture()
  const createElement = vi.fn(() => parking.canvas)
  vi.stubGlobal('document', { createElement })
  let nextHandle = 0
  let current: Buffer | null = null
  const kit = {
    get ctx() { return current },
    ColorSpace: { SRGB: {}, DISPLAY_P3: {} },
    GetWebGLContext: vi.fn((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext('webgl2') as unknown as Buffer | null
      if (!context) return 0
      const handle = ++nextHandle
      contexts.set(handle, context)
      handles.set(canvas, handle)
      current = context
      return handle
    }),
    deleteContext: vi.fn((handle: number) => {
      if (!contexts.delete(handle)) throw new Error('WebGL handle released twice')
      // Preserve ctx, matching installed CanvasKit's direct delete behavior.
    }),
    MakeGrContext: vi.fn((handle: number) => {
      const context = contexts.get(handle)
      if (!context) return null
      current = context
      if (failGrContext.has(context)) return null
      return { Gd: handle, delete: vi.fn(() => { current = context }) }
    }),
    MakeOnScreenGLSurface: vi.fn((context: { Gd: number }) => {
      current = contexts.get(context.Gd) ?? null
      return { delete: vi.fn() }
    })
  }
  return {
    kit, ck: kit as unknown as CanvasKit, contexts, handles,
    failGrContext, parking, createElement
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test.each(['presentation', 'grContext'] as const)(
  '%s refusal unregisters its handle and releases the failed canvas reference',
  (failure) => {
    const f = kitFixture()
    const live = canvasFixture()
    const other = makeGLSurface(f.ck, live.canvas, undefined, null, 'srgb')
    const failed = canvasFixture(failure === 'presentation')
    if (failure === 'grContext') f.failGrContext.add(failed.buffer)

    const result = makeGLSurface(f.ck, failed.canvas, undefined, null, 'srgb')
    const failedHandle = f.handles.get(failed.canvas)!
    expect(result).toEqual({
      surface: null, glContext: null, glHandle: null, presentation: null
    })
    expect(f.kit.deleteContext.mock.calls).toEqual([[failedHandle]])
    expect(f.contexts.has(failedHandle)).toBe(false)
    expect(f.contexts.has(other.glHandle!)).toBe(true)
    expect(other.glContext!.delete).not.toHaveBeenCalled()
    // This owning assertion fails with either original direct delete path.
    expect(f.kit.ctx).not.toBe(failed.buffer)
    expect(f.kit.ctx).toBe(f.parking.buffer)
    expect(f.createElement).toHaveBeenCalledOnce()
    expect([f.parking.canvas.width, f.parking.canvas.height]).toEqual([1, 1])
    expect(f.kit.MakeOnScreenGLSurface).toHaveBeenCalledOnce()
  }
)

test('success preserves admitted surface ownership until its explicit release', () => {
  const f = kitFixture()
  const pane = canvasFixture()
  const result = makeGLSurface(f.ck, pane.canvas, { preserveDrawingBuffer: true }, null, 'srgb')
  expect(result.presentation).toBe('srgb')
  expect(result.glHandle).toBe(f.handles.get(pane.canvas))
  expect(result.surface).toBe(f.kit.MakeOnScreenGLSurface.mock.results[0]!.value)
  expect(result.glContext).toBe(f.kit.MakeGrContext.mock.results[0]!.value)
  expect(f.kit.GetWebGLContext).toHaveBeenCalledWith(pane.canvas, { preserveDrawingBuffer: 1 })
  expect(f.kit.deleteContext).not.toHaveBeenCalled()
  expect(f.createElement).not.toHaveBeenCalled()

  releaseWebGLContext(f.ck, result.glHandle!, pane.canvas)
  expect(f.kit.deleteContext.mock.calls).toEqual([[result.glHandle]])
  expect(f.kit.ctx).toBe(f.parking.buffer)
})

test('releasing a non-current handle preserves the other live current pane', () => {
  const f = kitFixture()
  const first = canvasFixture()
  const second = canvasFixture()
  const old = makeGLSurface(f.ck, first.canvas, undefined, null, 'srgb')
  const live = makeGLSurface(f.ck, second.canvas, undefined, null, 'srgb')
  releaseWebGLContext(f.ck, old.glHandle!, first.canvas)
  expect(f.kit.ctx).toBe(second.buffer)
  expect(f.contexts.has(live.glHandle!)).toBe(true)
  expect(live.glContext!.delete).not.toHaveBeenCalled()
  expect(f.kit.deleteContext.mock.calls).toEqual([[old.glHandle]])
  expect(f.createElement).not.toHaveBeenCalled()
})

test('presentation refusal with a supplied context never retires its owner', () => {
  const f = kitFixture()
  const supplied = canvasFixture()
  const owned = makeGLSurface(f.ck, supplied.canvas, undefined, null, 'srgb')
  const other = canvasFixture()
  const live = makeGLSurface(f.ck, other.canvas, undefined, null, 'srgb')
  const refused = canvasFixture(true)
  const result = makeGLSurface(f.ck, refused.canvas, undefined, owned.glContext, 'srgb')
  expect(result).toEqual({
    surface: null, glContext: owned.glContext, glHandle: null, presentation: null
  })
  expect(f.kit.GetWebGLContext).toHaveBeenCalledTimes(2)
  expect(f.kit.MakeGrContext).toHaveBeenCalledTimes(2)
  expect(f.kit.deleteContext).not.toHaveBeenCalled()
  expect(f.kit.ctx).toBe(other.buffer)
  expect(f.contexts.has(owned.glHandle!)).toBe(true)
  expect(f.contexts.has(live.glHandle!)).toBe(true)
})

test('a supplied reusable context follows the original successful surface path', () => {
  const f = kitFixture()
  const pane = canvasFixture()
  const first = makeGLSurface(f.ck, pane.canvas, undefined, null, 'srgb')
  const replacement = makeGLSurface(f.ck, pane.canvas, undefined, first.glContext, 'srgb')
  expect(replacement.glContext).toBe(first.glContext)
  expect(replacement.glHandle).toBeNull()
  expect(replacement.presentation).toBe('srgb')
  expect(f.kit.GetWebGLContext).toHaveBeenCalledOnce()
  expect(f.kit.MakeGrContext).toHaveBeenCalledOnce()
  expect(f.kit.MakeOnScreenGLSurface).toHaveBeenCalledTimes(2)
  expect(f.kit.deleteContext).not.toHaveBeenCalled()
})

test('failed handle admission preserves the current pane and creates no parking context', () => {
  const f = kitFixture()
  const pane = canvasFixture()
  const live = makeGLSurface(f.ck, pane.canvas, undefined, null, 'srgb')
  const unavailable = { getContext: () => null } as unknown as HTMLCanvasElement
  expect(makeGLSurface(f.ck, unavailable, undefined, null, 'srgb')).toEqual({
    surface: null, glContext: null, glHandle: null, presentation: null
  })
  expect(f.kit.ctx).toBe(pane.buffer)
  expect(f.contexts.has(live.glHandle!)).toBe(true)
  expect(f.kit.MakeGrContext).toHaveBeenCalledOnce()
  expect(f.kit.deleteContext).not.toHaveBeenCalled()
  expect(f.createElement).not.toHaveBeenCalled()
})

test('normal current-context retirements reuse one per-kit parking handle', () => {
  const f = kitFixture()
  for (let i = 0; i < 2; i++) {
    const pane = canvasFixture()
    const result = makeGLSurface(f.ck, pane.canvas, undefined, null, 'srgb')
    releaseWebGLContext(f.ck, result.glHandle!, pane.canvas)
    expect(f.kit.ctx).toBe(f.parking.buffer)
    expect(f.kit.deleteContext).toHaveBeenCalledTimes(i + 1)
  }
  expect(f.createElement).toHaveBeenCalledOnce()
  expect(f.kit.GetWebGLContext).toHaveBeenCalledTimes(3)
  expect(f.contexts.size).toBe(1)
})
