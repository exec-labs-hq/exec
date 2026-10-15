import type { CanvasKit } from 'canvaskit-wasm'

import { needsFrame, SkiaRenderer } from '@exec-studio/core/canvas'
import type { Editor } from '@exec-studio/core/editor'
import { IS_BROWSER } from '@exec-studio/core/constants'

import {
  supportsWideGamutPresentation,
  type PresentationColorSpace
} from '#input/surface/color-space'
import {
  makeGLSurface,
  releaseWebGLContext,
  sizeCanvas,
  type CanvasGLContext,
  type CanvasGLHandle
} from '#input/surface/gl-surface'
import { createImagePreviewDecoder } from '#input/surface/image-preview'
import { createCanvasRenderLoop } from '#input/surface/render-loop'
import type { UseCanvasOptions } from '#input/surface/types'

type SurfaceManagerState = {
  renderer: SkiaRenderer | null
  glContext: CanvasGLContext | null
  glHandle: CanvasGLHandle | null
  /** The canvas the WebGL context belongs to, kept until the context is released. */
  glCanvas: HTMLCanvasElement | null
  presentation: PresentationColorSpace | null
}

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
  // Last actual sizing by this manager; CSS and DPR may change at equal backing size.
  let lastSizedCanvas: HTMLCanvasElement | null = null
  let lastCanvasSize: ReturnType<typeof canvasSize> | null = null
  function canvasSize(canvas: HTMLCanvasElement) {
    return [canvas.clientWidth, canvas.clientHeight,
      IS_BROWSER ? window.devicePixelRatio || 1 : 1, canvas.width, canvas.height] as const
  }
  let sceneBackingRenderTimer: ReturnType<typeof setTimeout> | null = null

  function clearSceneBackingRenderTimer() {
    if (sceneBackingRenderTimer === null) return
    clearTimeout(sceneBackingRenderTimer)
    sceneBackingRenderTimer = null
  }

  /** Releases the Skia context and the WebGL context CanvasKit registered for this canvas. */
  function releaseGLContext() {
    state.glContext?.delete()
    state.glContext = null
    const ck = getCanvasKit()
    if (ck && state.glHandle !== null) releaseWebGLContext(ck, state.glHandle, state.glCanvas)
    state.glHandle = null
    state.glCanvas = null
  }

  function createSurface(
    canvas: HTMLCanvasElement,
    { reloadFonts = false }: { reloadFonts?: boolean } = {}
  ) {
    const ck = getCanvasKit()
    if (!ck) return

    if (state.renderer) editor.removeCanvasRenderer(state.renderer)
    state.renderer?.destroy()
    state.renderer = null
    releaseGLContext()

    sizeCanvas(canvas, editor, options?.onViewportResize)
    lastSizedCanvas = canvas
    lastCanvasSize = canvasSize(canvas)

    const result = makeGLSurface(
      ck,
      canvas,
      options,
      state.glContext,
      options?.colorSpace ?? editor.graph.documentColorSpace
    )
    state.glContext = result.glContext
    state.glHandle = result.glHandle
    state.glCanvas = result.glHandle === null ? null : canvas
    state.presentation = result.presentation
    options?.onPresentation?.(result.presentation)
    const surface = result.surface
    if (!surface) {
      canvas.dataset.surfaceError = 'webgl'
      return
    }

    const glCtx = canvas.getContext('webgl2') ?? null
    state.renderer = new SkiaRenderer(ck, surface, glCtx)
    state.renderer.onImagePreviewReady = () => renderLoop.markDirty()
    state.renderer.imagePreviews.setDecoder(createImagePreviewDecoder())
    state.renderer.presentationColorSpace = result.presentation ?? 'srgb'
    state.renderer.tracksSceneSettlement = options?.layer !== 'overlays'
    state.renderer.tiledSceneEnabled = options?.sceneRenderer === 'tiled'
    editor.setCanvasKit(ck, state.renderer)
    canvas.dataset.ready = '1'

    // When the surface is recreated after a resize fallback, destroyRenderer
    // has cleared the module-level fontProvider — the new renderer must reload.
    // On initial mount, kit-loader.init() handles loadFonts, so skip here.
    if (reloadFonts && !isDestroyed()) {
      void state.renderer.loadFonts(renderNow).then(() => {
        if (!isDestroyed()) renderNow()
        return undefined
      })
    }
  }

  function acknowledgePresentation() {
    const renderedState = options?.getRenderState?.() ?? editor.state
    options?.onPresented?.({
      renderVersion: renderedState.renderVersion,
      sceneVersion: renderedState.sceneVersion
    })
  }

  /** UI floating over the canvas this frame, which edge-pinned overlays avoid. */
  function overlayObstacles() {
    return options?.getOverlayObstacles?.() ?? []
  }

  function renderNow() {
    if (!state.renderer || isDestroyed()) return
    state.renderer.overlayObstacles = overlayObstacles()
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
      editor.isInteractiveEditing()
    )
    renderLoop.markRendered()
    // Motion only: frames are scheduled while a sweep runs or a completion fade is unfinished.
    if (generation && needsFrame(generation.items, generation.theme, performance.now())) {
      renderLoop.markDirty()
    }
    options?.onFrame?.({ panX: view.panX, panY: view.panY, zoom: view.zoom })
    acknowledgePresentation()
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
    shouldSuspendRender: options?.shouldSuspendRender
  })

  function resizeCanvas(canvas: HTMLCanvasElement) {
    const ck = getCanvasKit()
    if (!ck || !state.renderer) {
      createSurface(canvas)
      return
    }

    const measured = canvasSize(canvas)
    if (lastSizedCanvas === canvas &&
      lastCanvasSize?.every((value, index) => value === measured[index]) &&
      wantsWideGamut() === (state.presentation === 'display-p3')) return

    sizeCanvas(canvas, editor, options?.onViewportResize)
    lastSizedCanvas = canvas
    lastCanvasSize = canvasSize(canvas)

    const result = makeGLSurface(
      ck,
      canvas,
      options,
      state.glContext,
      options?.colorSpace ?? editor.graph.documentColorSpace
    )
    state.glContext = result.glContext
    state.presentation = result.presentation
    options?.onPresentation?.(result.presentation)
    const surface = result.surface
    if (!surface) {
      console.warn('Falling back to full surface recreation after resize')
      createSurface(canvas, { reloadFonts: true })
      return
    }
    state.renderer.presentationColorSpace = result.presentation ?? 'srgb'
    state.renderer.replaceSurface(surface)
    renderNow()
  }

  const wantsWideGamut = () =>
    (options?.colorSpace ?? editor.graph.documentColorSpace) === 'display-p3' && supportsWideGamutPresentation()

  /** A P3 document needs the P3 surface, and vice versa; documents arrive after mount. */
  function refreshPresentation() {
    if (isDestroyed()) return
    const canvas = canvasRef.value
    if (!canvas) return
    if (wantsWideGamut() === (state.presentation === 'display-p3')) return
    createSurface(canvas, { reloadFonts: true })
  }

  const stopPresentationRefresh = editor.onEditorEvent('graph:replaced', refreshPresentation)
  const stopColorSpaceRefresh = editor.onEditorEvent(
    'document:color-space-changed',
    refreshPresentation
  )

  function destroy() {
    lastSizedCanvas = null
    lastCanvasSize = null
    stopPresentationRefresh()
    stopColorSpaceRefresh()
    clearSceneBackingRenderTimer()
    renderLoop.pause()
    if (state.renderer) editor.removeCanvasRenderer(state.renderer)
    state.renderer?.destroy()
    releaseGLContext()
  }

  return {
    createSurface,
    resizeCanvas,
    renderNow,
    destroy,
    markDirty: () => renderLoop.markDirty(),
    getRenderer: () => state.renderer,
    getPresentation: () => state.presentation
  }
}

