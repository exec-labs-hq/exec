import type { SkiaRenderer } from '@exec-studio/core/canvas'
import type { Editor } from '@exec-studio/core/editor'

export type RulerVisibilityOptions = {
  showRulers?: boolean
}

export function createRulerVisibility(options?: RulerVisibilityOptions) {
  return () => options?.showRulers !== false
}

export function createCanvasHitTests(editor: Editor, getRenderer: () => SkiaRenderer | null) {
  function hitTestSectionTitle(canvasX: number, canvasY: number) {
    return (
      getRenderer()?.hitTestSectionTitle(
        editor.graph,
        canvasX,
        canvasY,
        editor.state.rotationPreview
      ) ?? null
    )
  }

  function hitTestComponentLabel(canvasX: number, canvasY: number) {
    return (
      getRenderer()?.hitTestComponentLabel(
        editor.graph,
        canvasX,
        canvasY,
        editor.state.rotationPreview
      ) ?? null
    )
  }

  function hitTestFrameTitle(canvasX: number, canvasY: number) {
    return (
      getRenderer()?.hitTestFrameTitle(
        editor.graph,
        canvasX,
        canvasY,
        editor.state.rotationPreview
      ) ?? null
    )
  }

  return { hitTestSectionTitle, hitTestComponentLabel, hitTestFrameTitle }
}
