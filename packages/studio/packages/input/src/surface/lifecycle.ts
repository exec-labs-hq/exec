import type { CanvasKit } from 'canvaskit-wasm'

import { needsFrame } from '@exec-studio/core/canvas'
import type { Editor } from '@exec-studio/core/editor'

import { supportsWideGamutPresentation } from '#input/surface/color-space'
import {
  animationFrameTargetOf,
  devicePixelRatioOf,
  documentOf
} from '#input/surface/owner-realm'
import { createCanvasRenderLoop } from '#input/surface/render-loop'
import {
  allocateManagedGLSurface,
  attachSurfaceRenderer,
  createSurfaceVisibilityController,
  INACTIVE_BACKING_RELEASE_MS,
  measureCanvasSize,
  releaseGLContextState,
  suspendSurfaceState,
  type CanvasMeasuredSize,
  type SurfaceManagerState
} from '#input/surface/suspension'
import type { UseCanvasOptions } from '#input/surface/types'

export { INACTIVE_BACKING_RELEASE_MS }

export function createCanvasSurfaceManager({
  editor,
  canvasRef,
  options,
  getCanvasKit,
  isDestroyed,
  shouldShowRulers
}: {
  editor: Editor
  canvasRef: { value: HTMLCanvasElement | null }
  options: UseCanvasOptions | undefined
  getCanvasKit: () => CanvasKit | null
  isDestroyed: () => boolean
  shouldShowRulers: () => boolean
}) {
  const state: SurfaceManagerState = {
    renderer: null,
    glContext: null,
    glHandle: null,
    glCanvas: null,
    presentation: null
  }
  let attachedCanvas: HTMLCanvasElement | null = canvasRef.value
  let lastSizedCanvas: HTMLCanvasElement | null = null
  let lastCanvasSize: CanvasMeasuredSize | null = null
  let sceneBackingRenderTimer: ReturnType<typeof setTimeout> | null = null
  let suspended = false
  let pendingReloadFonts = false
  let pendingResize = false
  let pendingPresentationRefresh = false

  function clearSceneBackingRenderTimer() {
    if (sceneBackingRenderTimer === null) return
    clearTimeout(sceneBackingRenderTimer)
    sceneBackingRenderTimer = null
  }

  const visibility = createSurfaceVisibilityController({
    initialVisible: options?.visible !== false,
    getDocument: () => documentOf(canvasRef.value),
    isDestroyed,
    isSuspended: () => suspended,
    onHide() {
      clearSceneBackingRenderTimer()
      renderLoop.cancelFrame()
    },
    onUnhide() {
      if (suspended) {
        resume()
        return
      }
      if (pendingPresentationRefresh) {
        pendingPresentationRefresh = false
        refreshPresentation()
      }
      if (pendingResize && canvasRef.value) {
        pendingResize = false
        resizeCanvas(canvasRef.value)
      }
      renderLoop.markDirty()
    },
    onInactiveTimeout: suspend
  })
  suspended = !visibility.isVisible()

  function attachCanvas(canvas: HTMLCanvasElement): boolean {
    canvasRef.value = canvas
    if (attachedCanvas === canvas) return false
    attachedCanvas = canvas
    if (!state.renderer && documentOf(canvas)?.visibilityState === 'hidden') suspended = true
    const wasSuspended = suspended
    visibility.syncVisibility()
    return wasSuspended && !suspended
  }

  function createSurface(
    canvas: HTMLCanvasElement,
    { reloadFonts = false }: { reloadFonts?: boolean } = {}
  ) {
    if (isDestroyed() || attachCanvas(canvas)) return
    if (suspended) {
      if (reloadFonts || !state.renderer) pendingReloadFonts = true
      return
    }
    const ck = getCanvasKit()
    if (!ck) return

    const reuseRenderer =
      state.renderer !== null && state.renderer.surfaceReleased && !reloadFonts
    if (!reuseRenderer) {
      if (state.renderer) editor.removeCanvasRenderer(state.renderer)
      state.renderer?.destroy()
      state.renderer = null
    }
    releaseGLContextState(state, getCanvasKit)

    const surface = allocateManagedGLSurface(ck, canvas, editor, options, state, false)
    if (!surface) {
      lastSizedCanvas = null
      lastCanvasSize = null
      if (canvas.dataset) delete canvas.dataset.ready
      canvas.dataset.surfaceError = 'webgl'
      return
    }
    lastSizedCanvas = canvas
    lastCanvasSize = measureCanvasSize(canvas)
    delete canvas.dataset.surfaceError
    attachSurfaceRenderer({
      ck, canvas, surface, editor, options, state, reuseRenderer, reloadFonts,
      isDestroyed, markDirty: () => renderLoop.markDirty()
    })
  }

  function renderNow() {
    if (
      !state.renderer ||
      state.renderer.surfaceReleased ||
      isDestroyed() ||
      suspended ||
      !visibility.isVisible()
    ) {
      return
    }
    state.renderer.overlayObstacles = options?.getOverlayObstacles?.() ?? []
    const generation = options?.getGenerationOverlay?.() ?? null
    state.renderer.generationOverlay = generation
    const view = options?.getRenderState?.() ?? editor.state
    state.renderer.renderFromEditorState(
      view,
      editor.graph,
      editor.textEditor,
      canvasRef.value?.clientWidth ?? 0,
      canvasRef.value?.clientHeight ?? 0,
      shouldShowRulers(),
      options?.layer ?? 'full',
      editor.isInteractiveEditing(),
      devicePixelRatioOf(canvasRef.value)
    )
    renderLoop.markRendered()
    if (generation && needsFrame(generation.items, generation.theme, performance.now())) {
      renderLoop.markDirty()
    }
    options?.onFrame?.({ panX: view.panX, panY: view.panY, zoom: view.zoom })
    options?.onPresented?.({ renderVersion: view.renderVersion, sceneVersion: view.sceneVersion })
    clearSceneBackingRenderTimer()
    if (options?.layer === 'scene' && state.renderer.tiledScenePending) {
      renderLoop.markDirty()
    }
    if (options?.layer === 'scene' && state.renderer.sceneBackingNeedsCrispRender) {
      const delay = Math.max(0, state.renderer.sceneBackingPreviewUntil - performance.now())
      sceneBackingRenderTimer = setTimeout(() => renderLoop.markDirty(), delay)
    }
  }

  const renderLoop = createCanvasRenderLoop(editor, renderNow, {
    layer: options?.layer,
    getRenderState: options?.getRenderState,
    getWindow: () => animationFrameTargetOf(canvasRef.value),
    shouldSuspendRender: () =>
      suspended || !visibility.isVisible() || options?.shouldSuspendRender?.() === true
  })

  function resizeCanvas(canvas: HTMLCanvasElement) {
    if (isDestroyed() || attachCanvas(canvas)) return
    if (suspended || !visibility.isVisible()) {
      pendingResize = true
      return
    }
    const ck = getCanvasKit()
    if (!ck || !state.renderer || state.renderer.surfaceReleased) {
      createSurface(canvas, { reloadFonts: !state.renderer })
      renderNow()
      return
    }
    const measured = measureCanvasSize(canvas)
    if (
      lastSizedCanvas === canvas &&
      lastCanvasSize?.every((value, index) => value === measured[index]) &&
      wantsWideGamut() === (state.presentation === 'display-p3')
    ) {
      return
    }

    const surface = allocateManagedGLSurface(ck, canvas, editor, options, state, true)
    if (!surface) {
      console.warn('Falling back to full surface recreation after resize')
      state.renderer.releaseSurfaceBacking()
      releaseGLContextState(state, getCanvasKit)
      createSurface(canvas)
      renderNow()
      return
    }
    lastSizedCanvas = canvas
    lastCanvasSize = measureCanvasSize(canvas)
    state.renderer.presentationColorSpace = state.presentation ?? 'srgb'
    state.renderer.replaceSurface(surface, canvas.getContext('webgl2') ?? null)
    renderNow()
  }

  const wantsWideGamut = () =>
    (options?.colorSpace ?? editor.graph.documentColorSpace) === 'display-p3' &&
    supportsWideGamutPresentation()

  function refreshPresentation() {
    if (isDestroyed()) return
    if (suspended || !visibility.isVisible()) {
      pendingPresentationRefresh = true
      return
    }
    const canvas = canvasRef.value
    if (!canvas || wantsWideGamut() === (state.presentation === 'display-p3')) return
    createSurface(canvas, { reloadFonts: true })
  }

  const stopPresentationRefresh = editor.onEditorEvent('graph:replaced', refreshPresentation)
  const stopColorSpaceRefresh = editor.onEditorEvent(
    'document:color-space-changed',
    refreshPresentation
  )

  function suspend() {
    if (suspended || isDestroyed()) return
    suspended = true
    visibility.clearTimer()
    clearSceneBackingRenderTimer()
    renderLoop.cancelFrame()
    suspendSurfaceState(state, canvasRef.value, getCanvasKit)
    lastSizedCanvas = null
    lastCanvasSize = null
  }

  function resume() {
    if (!suspended || isDestroyed()) return
    suspended = false
    visibility.clearTimer()
    const reloadFonts = !state.renderer || pendingReloadFonts
    pendingReloadFonts = false
    pendingResize = false
    pendingPresentationRefresh = false
    if (canvasRef.value) createSurface(canvasRef.value, { reloadFonts })
    renderLoop.markDirty()
  }

  function destroy() {
    attachedCanvas = null
    lastSizedCanvas = null
    lastCanvasSize = null
    visibility.destroy()
    stopPresentationRefresh()
    stopColorSpaceRefresh()
    clearSceneBackingRenderTimer()
    renderLoop.pause()
    if (state.renderer) editor.removeCanvasRenderer(state.renderer)
    state.renderer?.destroy()
    state.renderer = null
    releaseGLContextState(state, getCanvasKit)
  }

  return {
    createSurface, resizeCanvas, renderNow, suspend, resume,
    setVisible: visibility.setVisible, syncVisibility: visibility.syncVisibility,
    destroy, markDirty: () => renderLoop.markDirty(),
    getRenderer: () => state.renderer, getPresentation: () => state.presentation
  }
}
