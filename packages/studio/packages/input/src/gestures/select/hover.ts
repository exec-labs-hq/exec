import type { Editor } from '@exec-studio/core/editor'
import { hasBoundSketchEndpoints } from '@exec-studio/core/sketch'

import {
  buildResizeCursor,
  cornerRotationCursor,
  getHitHandleByMatrix,
  hitTestCornerRotationByMatrix
} from '#input/gestures/geometry'
import type { HitTestFns } from '#input/gestures/select'
import { getNodeEditState } from '#input/gestures/vector'

function getResizeCursorForSelection(cx: number, cy: number, editor: Editor): string | null {
  for (const id of editor.state.selectedIds) {
    const node = editor.graph.getNode(id)
    if (!node || hasBoundSketchEndpoints(node)) continue

    const handleHit = getHitHandleByMatrix(
      cx,
      cy,
      node,
      editor.graph,
      editor.renderer?.zoom ?? 1,
      editor.state.rotationPreview
    )
    if (handleHit?.handle) return buildResizeCursor(handleHit.rotation)
  }
  return null
}

function getRotationCursorForSelection(cx: number, cy: number, editor: Editor): string | null {
  if (editor.state.selectedIds.size !== 1) return null

  const id = [...editor.state.selectedIds][0]
  const node = editor.graph.getNode(id)
  if (!node || hasBoundSketchEndpoints(node)) return null

  const corner = hitTestCornerRotationByMatrix(
    cx,
    cy,
    node,
    editor.graph,
    editor.renderer?.zoom ?? 1,
    editor.state.rotationPreview
  )
  if (!corner) return null

  return cornerRotationCursor(corner, node, editor.graph, editor.state.rotationPreview)
}

function updateHoveredNode(
  cx: number,
  cy: number,
  editor: Editor,
  fns: Pick<
    HitTestFns,
    'hitTestInScope' | 'hitTestFrameTitle' | 'hitTestSectionTitle' | 'hitTestComponentLabel'
  >,
  deep: boolean
) {
  const hit = deep
    ? fns.hitTestInScope(cx, cy, true)
    : (fns.hitTestComponentLabel(cx, cy) ??
      fns.hitTestSectionTitle(cx, cy) ??
      fns.hitTestFrameTitle(cx, cy) ??
      fns.hitTestInScope(cx, cy, false))
  const editNodeId = getNodeEditState(editor)?.nodeId
  editor.setHoveredNode(
    hit && !editor.state.selectedIds.has(hit.id) && hit.id !== editNodeId ? hit.id : null
  )
}

export function updateHoverCursor(
  cx: number,
  cy: number,
  editor: Editor,
  fns: Pick<
    HitTestFns,
    'hitTestInScope' | 'hitTestFrameTitle' | 'hitTestSectionTitle' | 'hitTestComponentLabel'
  >,
  deep = false
): string | null {
  if (getNodeEditState(editor)) {
    editor.setHoveredNode(null)
    return null
  }

  const cursor =
    getResizeCursorForSelection(cx, cy, editor) ?? getRotationCursorForSelection(cx, cy, editor)
  updateHoveredNode(cx, cy, editor, fns, deep)
  return cursor
}
