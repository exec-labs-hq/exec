import type { createCanvasSurfaceManager } from './lifecycle'

/** Fonts belong to the supplied renderer; CanvasKit belongs to the caller. */
export function initializeCanvasSurface(
  canvas: HTMLCanvasElement,
  surface: ReturnType<typeof createCanvasSurfaceManager>,
  isDestroyed: () => boolean
) {
  surface.createSurface(canvas)
  const renderer = surface.getRenderer()
  surface.renderNow()
  void renderer?.loadFonts(() => {
    if (!isDestroyed()) surface.markDirty()
  }).then(() => {
    if (!isDestroyed()) surface.markDirty()
  }).catch((error: unknown) => {
    if (!isDestroyed()) console.error('Canvas fonts could not be loaded', error)
  })
}
