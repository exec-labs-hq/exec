import type { Editor } from '@exec-studio/core/editor'
import type { DragResize } from '../types'

export function cancelResizePreview(d: DragResize, editor: Editor) {
  editor.graph.updateNodePreview(d.nodeId, {
    ...d.origRect,
    vectorNetwork: d.origVectorNetwork,
    fillGeometry: d.origFillGeometry,
    strokeGeometry: d.origStrokeGeometry,
    derivedTextGlyphs: d.origDerivedTextGlyphs,
    strokes: d.origStrokes,
    textPathData: d.origTextPathData,
    textPathBox: d.origTextPathBox
  })
  editor.renderer?.invalidateVectorPath(d.nodeId)
  for (const [childId, orig] of d.origChildren ?? []) {
    editor.graph.updateNodePreview(childId, {
      x: orig.x,
      y: orig.y,
      width: orig.width,
      height: orig.height,
      vectorNetwork: orig.vectorNetwork,
      fillGeometry: orig.fillGeometry,
      strokeGeometry: orig.strokeGeometry,
      derivedTextGlyphs: orig.derivedTextGlyphs,
      strokes: orig.strokes,
      textPathData: orig.textPathData,
      textPathBox: orig.textPathBox
    })
    editor.renderer?.invalidateVectorPath(childId)
  }
  editor.requestRepaint()
}
