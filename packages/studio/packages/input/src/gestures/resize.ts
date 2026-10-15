export { constrainToAspectRatio } from '#input/gestures/resize/rect'
export { tryStartResize } from '#input/gestures/resize/start'

import type { Editor } from '@exec-studio/core/editor'
import { computeAllLayouts } from '@exec-studio/core/layout'
import { calibratePathTextLayout, reflowPathTextGlyphs } from '@exec-studio/core/text'
import type { SceneNode } from '@exec-studio/scene-graph'
import { copyStrokes } from '@exec-studio/scene-graph/copy'
import {
  computeConstrainedResizeChanges,
  scaledGeometryChanges,
  type ResizeSnapshot
} from '@exec-studio/scene-graph/resize'

import { calculateResizeRect } from '#input/gestures/resize/rect'
import { applyResizeSnap } from '#input/gestures/resize/snap'
import type { DragResize } from '#input/gestures/types'

/**
 * Resize path-text glyphs without baking anisotropic scale into fontSize.
 * commandsBlob stays in font units; paint multiplies by fontSize then scaleX/Y.
 * Accumulating scaleX/Y (not fontSize *= avg) keeps non-uniform stretch correct
 * under rotation — see drawDerivedText transform order.
 */
/**
 * Figma resize semantics for imported text-on-path: constant font size,
 * glyphs re-placed along the scaled path (see core/text/path). Used
 * instead of geometric glyph/silhouette scaling whenever the node still has
 * its layout path. Baked node-level silhouettes cannot follow re-placed
 * glyphs, so strokeGeometry is cleared — the renderer rebuilds silhouettes
 * per glyph — and stroke weight stays constant like the font size.
 */
function reflowedPathTextChanges(
  orig: Pick<ResizeSnapshot, 'textPathData' | 'textPathBox' | 'derivedTextGlyphs' | 'strokes'>,
  sx: number,
  sy: number
): Partial<SceneNode> | null {
  if (!orig.textPathData || !orig.textPathBox || !orig.derivedTextGlyphs?.length) return null
  const data = orig.textPathData
  const layout = calibratePathTextLayout(orig.derivedTextGlyphs, data, orig.textPathBox)
  if (!layout) return null
  const box = {
    x: orig.textPathBox.x * sx,
    y: orig.textPathBox.y * sy,
    width: orig.textPathBox.width * sx,
    height: orig.textPathBox.height * sy
  }
  const glyphs = reflowPathTextGlyphs(orig.derivedTextGlyphs, data, layout, box)
  if (!glyphs) return null
  return {
    derivedTextGlyphs: glyphs,
    textPathBox: box,
    strokeGeometry: [],
    strokes: copyStrokes(orig.strokes)
  }
}

function resizeChanges(
  d: DragResize,
  cx: number,
  cy: number,
  constrain: boolean,
  editor: Editor,
  disableSnapping: boolean
) {
  const { origRect } = d
  const calculatedRect = calculateResizeRect(
    d.handle,
    origRect,
    cx - d.startX,
    cy - d.startY,
    constrain
  )
  const newRect = constrain
    ? calculatedRect
    : applyResizeSnap(d, calculatedRect, editor, disableSnapping)

  const changes: Partial<SceneNode> = {
    ...newRect,
    ...scaledGeometryChanges(
      {
        vectorNetwork: d.origVectorNetwork,
        fillGeometry: d.origFillGeometry,
        strokeGeometry: d.origStrokeGeometry,
        derivedTextGlyphs: d.origDerivedTextGlyphs,
        strokes: d.origStrokes,
        textPathData: d.origTextPathData,
        textPathBox: d.origTextPathBox
      },
      origRect.width,
      origRect.height,
      newRect.width,
      newRect.height
    )
  }
  return { changes, newRect }
}

/**
 * Re-apply the root resize to descendants through the constraint engine, then
 * layer path-text reflow on top: constrained children get their own before/after
 * box, and path text must re-place glyphs along its path rather than scale as a
 * blob (see reflowedPathTextChanges).
 */
function applyConstrainedChildren(
  d: DragResize,
  newRect: Pick<SceneNode, 'width' | 'height'>,
  editor: Editor
) {
  if (!d.origChildren || d.origRect.width <= 0 || d.origRect.height <= 0) return
  const changes = computeConstrainedResizeChanges(
    editor.graph,
    d.nodeId,
    d.origRect,
    newRect,
    d.origChildren
  )
  for (const [childId, childChanges] of changes) {
    const orig = d.origChildren.get(childId)
    if (orig && orig.width > 0 && orig.height > 0) {
      const width = childChanges.width ?? orig.width
      const height = childChanges.height ?? orig.height
      const reflow = reflowedPathTextChanges(orig, width / orig.width, height / orig.height)
      if (reflow) Object.assign(childChanges, reflow)
    }
    editor.graph.updateNodePreview(childId, childChanges)
    editor.renderer?.invalidateVectorPath(childId)
  }
}

export function applyResize(
  dragState: DragResize,
  cx: number,
  cy: number,
  constrain: boolean,
  editor: Editor,
  disableSnapping = false
) {
  // Plain cells retain the original drag object and its cloneable geometry.
  const d = dragState
  const { changes, newRect } = resizeChanges(d, cx, cy, constrain, editor, disableSnapping)
  d.appliedRect = { ...newRect }
  if (d.origRect.width > 0 && d.origRect.height > 0) {
    const reflow = reflowedPathTextChanges(
      {
        textPathData: d.origTextPathData,
        textPathBox: d.origTextPathBox,
        derivedTextGlyphs: d.origDerivedTextGlyphs,
        strokes: d.origStrokes
      },
      newRect.width / d.origRect.width,
      newRect.height / d.origRect.height
    )
    if (reflow) Object.assign(changes, reflow)
  }
  editor.graph.updateNodePreview(d.nodeId, changes)
  if (changes.fillGeometry || changes.strokeGeometry || changes.vectorNetwork) {
    editor.renderer?.invalidateVectorPath(d.nodeId)
  }

  // Two passes around the layout run: the first sizes children so Yoga can
  // resolve HUG/FILL, the second re-applies against the settled boxes.
  applyConstrainedChildren(d, newRect, editor)
  editor.graph.runPreviewUpdates(() => computeAllLayouts(editor.graph, d.nodeId))
  applyConstrainedChildren(d, newRect, editor)
  editor.graph.runPreviewUpdates(() => computeAllLayouts(editor.graph, d.nodeId))
  editor.requestRepaint()
}

export { commitResizePreview } from './resize/commit'
