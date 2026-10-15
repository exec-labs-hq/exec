import type { Editor } from '@exec-studio/core/editor'
import type { DragMove } from '../types'
import { reparentDroppedNodes } from '../drop-target'

const AUTO_LAYOUT_REORDER_CLICK_SLOP = 3

function getMoveDistance(d: DragMove) {
  return Math.hypot(d.currentX - d.startX, d.currentY - d.startY)
}

function hasMoved(d: DragMove, editor: Editor) {
  return [...d.originals].some(([id, orig]) => {
    const node = editor.graph.getNode(id)
    return node && (node.x !== orig.x || node.y !== orig.y)
  })
}

function restoreOriginalPositions(d: DragMove, editor: Editor) {
  for (const [id, orig] of d.originals) {
    editor.graph.updateNodePositionPreview(id, orig.x, orig.y)
  }
}

function isLeavingAutoLayout(d: DragMove, id: string, editor: Editor) {
  const node = editor.graph.getNode(id)
  const parent = editor.graph.getNode(node?.parentId ?? '')
  if (d.keepParents || !parent || parent.layoutMode === 'NONE') return false
  if (node?.layoutPositioning === 'ABSOLUTE') return false
  return (editor.state.dropTargetId ?? editor.state.currentPageId) !== parent.id
}

function applyFinalPositions(d: DragMove, editor: Editor) {
  for (const [id, orig] of d.originals) {
    const position = { x: orig.x + d.appliedDx, y: orig.y + d.appliedDy }
    // Laying out now would snap the layer back into its slot before it leaves the frame.
    if (isLeavingAutoLayout(d, id, editor)) editor.graph.updateNode(id, position)
    else editor.updateNode(id, position)
  }
}

/** Closes the gaps moved layers leave in auto layout frames. */
function layOutOriginalParents(d: DragMove, editor: Editor) {
  for (const parentId of new Set([...d.originals.values()].map((orig) => orig.parentId))) {
    if (editor.graph.getNode(parentId)?.layoutMode !== 'NONE') editor.runLayoutForNode(parentId)
  }
}

/** Control into auto layout: absolute first, so layout keeps the positions the move writes. */
function ignoreTargetAutoLayout(d: DragMove, editor: Editor) {
  const targetId = editor.state.dropTargetId
  const target = targetId ? editor.graph.getNode(targetId) : null
  if (d.keepParents || !d.ignoreAutoLayout || !target || target.layoutMode === 'NONE') return
  for (const id of d.originals.keys()) {
    if (editor.graph.getNode(id)?.layoutPositioning === 'ABSOLUTE') continue
    editor.updateNodeWithUndo(id, { layoutPositioning: 'ABSOLUTE' }, 'Ignore auto layout')
  }
}

function dropMovedNodes(d: DragMove, editor: Editor) {
  const ids = [...d.originals.keys()]
  reparentDroppedNodes(editor, ids, editor.state.dropTargetId)
  for (const id of ids) {
    if (editor.graph.getNode(id)?.type === 'SECTION') editor.adoptCoveredLayers(id)
  }
}

function movedParentIds(d: DragMove, editor: Editor) {
  const ids = new Set<string>()
  for (const [id, orig] of d.originals) {
    ids.add(orig.parentId)
    const parentId = editor.graph.getNode(id)?.parentId
    if (parentId) ids.add(parentId)
  }
  return ids
}

function placeAbsoluteDrop(d: DragMove, editor: Editor) {
  const targetId = editor.state.dropTargetId
  const index = d.absoluteInsertIndex
  if (!targetId || index === undefined) return
  const ids = [...d.originals.keys()].filter(
    (id) => editor.graph.getNode(id)?.parentId === targetId
  )
  for (const [offset, id] of ids.entries())
    editor.reorderChildWithUndo(id, targetId, index + offset)
}

export function handleMoveUp(d: DragMove, editor: Editor) {
  if (!d.dragStarted) {
    editor.setLayoutInsertIndicator(null)
    editor.setSnapGuides([])
    editor.setDropTarget(null)
    if (d.selectOnClick) editor.select([d.selectOnClick])
    return
  }

  const indicator = editor.state.layoutInsertIndicator
  editor.setLayoutInsertIndicator(null)
  editor.setSnapGuides([])

  if (indicator) {
    if (getMoveDistance(d) < AUTO_LAYOUT_REORDER_CLICK_SLOP) {
      editor.setDropTarget(null)
      return
    }
    // Claiming a slot records its own step; the batch makes it one undo with the reorder.
    editor.undo.runBatch('Reorder', () => {
      for (const id of d.originals.keys()) {
        editor.reorderInAutoLayout(id, indicator.parentId, indicator.index)
      }
    })
    editor.setDropTarget(null)
    return
  }

  const moved = hasMoved(d, editor)

  if (d.duplicated && !moved) {
    const previousSelection = d.duplicatedPreviousSelection ?? new Set<string>()
    for (const id of [...d.originals.keys()].toReversed()) editor.graph.deleteNode(id)
    editor.select([...previousSelection])
    editor.requestRender()
    editor.setDropTarget(null)
    return
  }

  // The batch keeps a slot claim in the same undo step; it carries the edit's own name.
  editor.undo.runBatch(d.duplicated ? 'Duplicate' : 'Move', () => {
    if (moved) {
      ignoreTargetAutoLayout(d, editor)
      restoreOriginalPositions(d, editor)
      applyFinalPositions(d, editor)
      if (!d.keepParents) dropMovedNodes(d, editor)
      layOutOriginalParents(d, editor)
    }
    if (d.duplicated) {
      editor.commitDuplicateMove(
        [...d.originals.keys()],
        d.duplicatedPreviousSelection ?? new Set<string>()
      )
    } else if (moved) {
      editor.commitMoveWithReparent(d.originals)
    }
    // After the move is recorded, so undo restores the order before taking the layers back out.
    if (moved && !d.keepParents) placeAbsoluteDrop(d, editor)
    // Groups and booleans the layers left or moved inside fit their children again.
    if (moved) editor.fitEnclosingGroups(movedParentIds(d, editor))
  })
  editor.setDropTarget(null)
}

export function cancelMovePreview(d: DragMove, editor: Editor) {
  if (d.duplicated) {
    for (const id of [...d.originals.keys()].toReversed()) editor.graph.deleteNode(id)
    editor.select([...(d.duplicatedPreviousSelection ?? new Set<string>())])
  } else restoreOriginalPositions(d, editor)
  editor.requestRender()
}
