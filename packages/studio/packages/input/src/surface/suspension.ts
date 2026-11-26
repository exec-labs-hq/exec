import type { CanvasKit, Surface } from 'canvaskit-wasm'

import { SkiaRenderer } from '@exec-studio/core/canvas'
import type { Editor } from '@exec-studio/core/editor'

import type { PresentationColorSpace } from '#input/surface/color-space'
import {
  makeGLSurface,
  releaseWebGLContext,
  sizeCanvas,
  type CanvasGLContext,
  type CanvasGLHandle
} from '#input/surface/gl-surface'
import { createImagePreviewDecoder } from '#input/surface/image-preview'
import { devicePixelRatioOf } from '#input/surface/owner-realm'
import type { UseCanvasOptions } from '#input/surface/types'

export const INACTIVE_BACKING_RELEASE_MS = 5_000

export type SurfaceManagerState = {
  renderer: SkiaRenderer | null
  glContext: CanvasGLContext | null
  glHandle: CanvasGLHandle | null
  /** The canvas the WebGL context belongs to, kept until the context is released. */
  glCanvas: HTMLCanvasElement | null
  presentation: PresentationColorSpace | null
}

export type CanvasMeasuredSize = readonly [number, number, number, number, number]

export function measureCanvasSize(canvas: HTMLCanvasElement): CanvasMeasuredSize {
  return [
    canvas.clientWidth,
    canvas.clientHeight,
    devicePixelRatioOf(canvas),
    canvas.width,
    canvas.height
  ] as const
}

export function allocateManagedGLSurface(
  ck: CanvasKit,
  canvas: HTMLCanvasElement,
  editor: Editor,
  options: UseCanvasOptions | undefined,
  state: SurfaceManagerState,
  reuseContext: boolean
): Surface | null {
  sizeCanvas(canvas, editor, options?.onViewportResize)
  const result = makeGLSurface(
    ck,
    canvas,
    options,
    reuseContext ? state.glContext : null,
    options?.colorSpace ?? editor.graph.documentColorSpace
  )
  state.glContext = result.glContext
  if (!reuseContext || result.glHandle !== null) {
    state.glHandle = result.glHandle
    state.glCanvas = result.glHandle === null ? null : canvas
  }
  state.presentation = result.presentation
  options?.onPresentation?.(result.presentation)
  return result.surface
}

/** Releases the Skia context and the WebGL context CanvasKit registered for this canvas. */
export function releaseGLContextState(
  state: SurfaceManagerState,
  getCanvasKit: () => CanvasKit | null
): void {
  state.glContext?.setResourceCacheLimitBytes?.(0)
  state.glContext?.releaseResourcesAndAbandonContext?.()
  state.glContext?.delete()
  state.glContext = null
  const ck = getCanvasKit()
  if (ck && state.glHandle !== null) releaseWebGLContext(ck, state.glHandle, state.glCanvas)
  state.glHandle = null
  state.glCanvas = null
}

export function suspendSurfaceState(
  state: SurfaceManagerState,
  canvas: HTMLCanvasElement | null,
  getCanvasKit: () => CanvasKit | null
): void {
  state.renderer?.releaseSurfaceBacking()
  releaseGLContextState(state, getCanvasKit)
  state.presentation = null
  if (canvas) {
    if (canvas.dataset) delete canvas.dataset.ready
    canvas.width = 1
    canvas.height = 1
  }
}

export function attachSurfaceRenderer({
  ck,
  canvas,
  surface,
  editor,
  options,
  state,
  reuseRenderer,
  reloadFonts,
  isDestroyed,
  markDirty
}: {
  ck: CanvasKit
  canvas: HTMLCanvasElement
  surface: Surface
  editor: Editor
  options: UseCanvasOptions | undefined
  state: SurfaceManagerState
  reuseRenderer: boolean
  reloadFonts: boolean
  isDestroyed: () => boolean
  markDirty: () => void
}): void {
  const glCtx = canvas.getContext('webgl2') ?? null
  if (reuseRenderer && state.renderer) {
    state.renderer.presentationColorSpace = state.presentation ?? 'srgb'
    state.renderer.replaceSurface(surface, glCtx)
    canvas.dataset.ready = '1'
    return
  }
  state.renderer = new SkiaRenderer(ck, surface, glCtx)
  state.renderer.onImagePreviewReady = markDirty
  state.renderer.imagePreviews.setDecoder(createImagePreviewDecoder())
  state.renderer.presentationColorSpace = state.presentation ?? 'srgb'
  state.renderer.tracksSceneSettlement = options?.layer !== 'overlays'
  state.renderer.tiledSceneEnabled = options?.sceneRenderer === 'tiled'
  editor.setCanvasKit(ck, state.renderer)
  canvas.dataset.ready = '1'
  if (reloadFonts) reloadRendererFonts(state.renderer, isDestroyed, markDirty)
}

export function reloadRendererFonts(
  renderer: SkiaRenderer,
  isDestroyed: () => boolean,
  markDirty: () => void
): void {
  if (isDestroyed()) return
  void renderer
    .loadFonts(() => {
      if (!isDestroyed()) markDirty()
    })
    .then(() => {
      if (!isDestroyed()) markDirty()
      return undefined
    })
    .catch((error: unknown) => {
      if (!isDestroyed()) console.error('Canvas fonts could not be loaded', error)
    })
}

function resolveObservedDocument(getDocument?: () => Document | null | undefined): Document | null {
  const explicit = getDocument?.()
  if (explicit) return explicit
  return typeof document !== 'undefined' ? document : null
}

export interface SurfaceVisibilityController {
  isVisible: () => boolean
  clearTimer: () => void
  syncVisibility: () => void
  setVisible: (nextVisible: boolean) => void
  destroy: () => void
}

export function createSurfaceVisibilityController({
  initialVisible = true,
  getDocument,
  isDestroyed,
  isSuspended,
  onHide,
  onUnhide,
  onInactiveTimeout
}: {
  initialVisible?: boolean
  getDocument?: () => Document | null | undefined
  isDestroyed: () => boolean
  isSuspended: () => boolean
  onHide: () => void
  onUnhide: () => void
  onInactiveTimeout: () => void
}) {
  let surfaceVisible = initialVisible
  let observedDoc: Document | null = null
  let stopDocumentListener = () => {}

  function bindDocument() {
    const nextDoc = resolveObservedDocument(getDocument)
    if (nextDoc === observedDoc) return
    stopDocumentListener()
    observedDoc = nextDoc
    if (nextDoc && typeof nextDoc.addEventListener === 'function') {
      nextDoc.addEventListener('visibilitychange', syncVisibility)
      stopDocumentListener = () => {
        nextDoc.removeEventListener?.('visibilitychange', syncVisibility)
      }
    } else {
      stopDocumentListener = () => {}
    }
  }

  bindDocument()
  const isVisible = () =>
    surfaceVisible && (!observedDoc || observedDoc.visibilityState !== 'hidden')
  let lastVisible = isVisible()
  let timer: ReturnType<typeof setTimeout> | null = null

  function clearTimer() {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }

  function syncVisibility() {
    if (isDestroyed()) return
    bindDocument()
    const nextVisible = isVisible()
    if (nextVisible === lastVisible) {
      if (nextVisible && isSuspended()) {
        clearTimer()
        onUnhide()
      }
      return
    }
    lastVisible = nextVisible
    if (!nextVisible) {
      onHide()
      clearTimer()
      if (!isSuspended()) {
        timer = setTimeout(() => {
          timer = null
          onInactiveTimeout()
        }, INACTIVE_BACKING_RELEASE_MS)
      }
      return
    }
    clearTimer()
    onUnhide()
  }

  return {
    isVisible,
    clearTimer,
    syncVisibility,
    setVisible(nextVisible: boolean) {
      surfaceVisible = nextVisible
      syncVisibility()
    },
    destroy() {
      clearTimer()
      stopDocumentListener()
      observedDoc = null
    }
  }
}
