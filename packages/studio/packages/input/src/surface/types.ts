import type { GenerationOverlay } from '@exec-studio/core/canvas'
import type { EditorState } from '@exec-studio/core/editor'
import type { ViewportTransform } from '@exec-studio/core/geometry'
import type { Rect } from '@exec-studio/scene-graph/primitives'

import type { PresentationColorSpace } from '#input/surface/color-space'

/**
 * Options for {@link useCanvas}.
 */
export type CanvasRenderLayer = 'full' | 'scene' | 'overlays'

export interface UseCanvasOptions {
  colorSpace?: PresentationColorSpace
  visible?: boolean
  shouldSuspendRender?: () => boolean
  onPresented?: (versions: { renderVersion: number; sceneVersion: number }) => void
  /**
   * Selects which render layer this canvas owns.
   */
  layer?: CanvasRenderLayer
  /**
   * Enables the experimental tiled scene renderer for this surface.
   */
  sceneRenderer?: 'retained' | 'tiled'
  /**
   * Forces ruler visibility on or off for this canvas.
   *
   * When omitted, rulers remain visible.
   */
  showRulers?: boolean
  /**
   * Screen rectangles of UI floating over this canvas, in canvas CSS pixels, read every frame.
   * Overlays that pin to the viewport edge, such as issue edge pins, keep clear of them.
   */
  getOverlayObstacles?: () => readonly Rect[]
  /**
   * Presentation-only generation placeholders, read once per frame (contracts 13.5).
   */
  getGenerationOverlay?: () => GenerationOverlay | null
  /**
   * Keeps the drawing buffer after presenting frames.
   *
   * Useful for screenshot or pixel-readback workflows, but may increase memory
   * usage depending on the browser and GPU backend.
   */
  preserveDrawingBuffer?: boolean
  /**
   * Called once the rendering surface is ready.
   */
  onReady?: () => void
  /**
   * Reports the color space the canvas actually presents, including fallbacks, or null
   * when no surface could be configured.
   */
  onPresentation?: (colorSpace: PresentationColorSpace | null) => void
  /**
   * Supplies the view state rendered by this canvas. Defaults to `editor.state`.
   *
   * Multiple canvas surfaces can use independent view state while sharing one
   * document graph, history, and editor event bus.
   */
  getRenderState?: () => EditorState
  /**
   * Called after each frame this canvas draws, with the pan and zoom it was drawn at. DOM laid
   * over the canvas, such as preview islands, follows these to stay in step with the drawing
   * instead of running ahead of it while the canvas is still catching up.
   */
  onFrame?: (view: ViewportTransform) => void
  /**
   * Receives this canvas surface's CSS viewport size after creation and resize.
   */
  onViewportResize?: (width: number, height: number) => void
}
