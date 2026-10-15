import type { SceneNode } from '@exec-studio/scene-graph'

import {
  autoLayoutInsertIndex,
  computeAutoLayoutIndicator,
  computeAutoLayoutIndicatorForFrame
} from '#input/gestures/auto-layout'
import {
  isPastPointerDragThreshold,
  POINTER_DRAG_START_THRESHOLD_PX
} from '#input/gestures/drag-threshold'
import { findMoveDropTarget } from '#input/gestures/drop-target'
export { duplicateAndDrag } from '#input/gestures/duplicate-drag'
import { AUTO_LAYOUT_BREAK_THRESHOLD } from '@exec-studio/core/constants'
import type { Editor } from '@exec-studio/core/editor'

import { applyMoveSnap } from '#input/gestures/move-snap'
import type { DragMove } from '#input/gestures/types'

const AUTO_LAYOUT_CROSS_AXIS_DRAG_TOLERANCE = 96
export const MOVE_DRAG_START_THRESHOLD_PX = POINTER_DRAG_START_THRESHOLD_PX

function isInsideAutoLayoutDragBounds(parentId: string, cx: number, cy: number, editor: Editor) {
  const parent = editor.graph.getNode(parentId)
  if (!parent) return false
  const abs = editor.graph.getAbsolutePosition(parentId)
  const isRow = parent.layoutMode === 'HORIZONTAL'
  const mainStart = isRow ? abs.x : abs.y
  const mainSize = isRow ? parent.width : parent.height
  const crossStart = isRow ? abs.y : abs.x
  const crossSize = isRow ? parent.height : parent.width
  const main = isRow ? cx : cy
  const cross = isRow ? cy : cx
  return (
    main >= mainStart - AUTO_LAYOUT_BREAK_THRESHOLD &&
    main <= mainStart + mainSize + AUTO_LAYOUT_BREAK_THRESHOLD &&
    cross >= crossStart - AUTO_LAYOUT_CROSS_AXIS_DRAG_TOLERANCE &&
    cross <= crossStart + crossSize + AUTO_LAYOUT_CROSS_AXIS_DRAG_TOLERANCE
  )
}

export function detectAutoLayoutParent(editor: Editor): string | undefined {
  if (editor.state.selectedIds.size !== 1) return undefined
  const selectedId = [...editor.state.selectedIds][0]
  const selectedNode = editor.graph.getNode(selectedId)
  if (!selectedNode?.parentId) return undefined
  const parent = editor.graph.getNode(selectedNode.parentId)
  if (parent && parent.layoutMode !== 'NONE' && selectedNode.layoutPositioning !== 'ABSOLUTE') {
    return parent.id
  }
  return undefined
}

/** Keys held during a move. Figma maps Control to both, Shift to an axis lock. */
export interface MoveModifiers {
  /** Turns off snapping and drops into auto layout as an absolute-positioned layer. */
  ctrlKey?: boolean
  /** Locks the move to the axis it has travelled furthest along. */
  shiftKey?: boolean
}

function lockToAxis(dx: number, dy: number, lock: boolean) {
  if (!lock) return { dx, dy }
  return Math.abs(dx) >= Math.abs(dy) ? { dx, dy: 0 } : { dx: 0, dy }
}

/**
 * Where Control drops layers among an auto layout frame's children. Like Figma, layers from
 * elsewhere go in at the cursor; layers already in the frame go on top.
 */
function absoluteInsertIndex(
  d: DragMove,
  target: SceneNode | null,
  cx: number,
  cy: number,
  editor: Editor,
  moving: ReadonlySet<string>
) {
  if (!d.ignoreAutoLayout || !target || target.layoutMode === 'NONE') return undefined
  // The graph clamps an index past the end, which puts the layers on top.
  if ([...d.originals.values()].some((orig) => orig.parentId === target.id))
    return target.childIds.length
  return autoLayoutInsertIndex(target, cx, cy, editor, moving)
}

function isPastDragStartThreshold(d: DragMove, sx: number, sy: number) {
  return isPastPointerDragThreshold(d.startScreenX, d.startScreenY, sx, sy)
}

export function handleMoveMove(
  d: DragMove,
  cx: number,
  cy: number,
  sx: number,
  sy: number,
  editor: Editor,
  modifiers: MoveModifiers = {}
) {
  d.currentX = cx
  d.currentY = cy
  d.ignoreAutoLayout = modifiers.ctrlKey === true

  if (!d.dragStarted) {
    if (!isPastDragStartThreshold(d, sx, sy)) return
    d.dragStarted = true
  }

  let { dx, dy } = lockToAxis(cx - d.startX, cy - d.startY, modifiers.shiftKey === true)

  if (d.autoLayoutParentId && !d.brokeFromAutoLayout) {
    if (!d.ignoreAutoLayout && isInsideAutoLayoutDragBounds(d.autoLayoutParentId, cx, cy, editor)) {
      computeAutoLayoutIndicator(d, cx, cy, editor)
      return
    }
    d.brokeFromAutoLayout = true
    editor.setLayoutInsertIndicator(null)
  }

  const moving = new Set(d.originals.keys())
  const dropTarget = d.keepParents ? null : findMoveDropTarget(cx, cy, editor, moving)
  d.absoluteInsertIndex = absoluteInsertIndex(d, dropTarget, cx, cy, editor, moving)

  if (dropTarget && dropTarget.layoutMode !== 'NONE' && !d.ignoreAutoLayout) {
    computeAutoLayoutIndicatorForFrame(dropTarget, cx, cy, editor)
    editor.setDropTarget(dropTarget.id)
    let firstApplied: { dx: number; dy: number } | null = null
    for (const [id, orig] of d.originals) {
      const previewX = Math.round(orig.x + dx)
      const previewY = Math.round(orig.y + dy)
      firstApplied ??= { dx: previewX - orig.x, dy: previewY - orig.y }
      editor.graph.updateNodePositionPreview(id, previewX, previewY)
    }
    if (firstApplied) {
      d.appliedDx = firstApplied.dx
      d.appliedDy = firstApplied.dy
    }
    editor.requestRepaint()
    return
  }

  editor.setLayoutInsertIndicator(null)

  const snapped = applyMoveSnap(d, dx, dy, editor, modifiers.ctrlKey === true)
  // Snapping must not pull the layer off a locked axis.
  ;({ dx, dy } = lockToAxis(snapped.dx, snapped.dy, modifiers.shiftKey === true))
  d.appliedDx = dx
  d.appliedDy = dy

  for (const [id, orig] of d.originals) {
    editor.graph.updateNodePositionPreview(id, orig.x + dx, orig.y + dy)
  }

  editor.setDropTarget(dropTarget?.id ?? null)
  editor.requestRepaint()
}

export { handleMoveUp } from './move/commit'
