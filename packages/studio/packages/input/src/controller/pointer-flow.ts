import type { Editor } from '@exec-studio/core/editor'
import type { Cell } from '../runtime'
import type { DragState, DragPan, DragRotate, DragMarquee } from '../gestures/types'
import type { createGuideInput } from '../guides/input'
import { selectedTopLevelGuideFrameId } from '../guides/input'
import { handlePenDragMove, updatePenHover } from '../pen/input'
import { updateNodeEditHover, handleBendHandleMove, handleNodeEditPointerUp } from '../vector/input'
import { penPressure } from '../gestures/pen-pressure'
import { handleDrawMove } from '../gestures/draw'
import { handleMoveMove, handleMoveUp } from '../gestures/move'
import { applyResize, commitResizePreview } from '../gestures/resize'
import { updateHoverCursor } from '../gestures/select'
import type { HitTestFns } from '../gestures/select'
import { resolveAutoLayoutHover } from '../gestures/auto-layout-hover'
import { handleNodeEditMove } from '../gestures/vector'

export function createPointerFlow({ editor, drag, pointerInside, lastPointer, cursorOverride, spaceHeld, getCoords, guideInput, hitFns, isEnabled, canNavigate, onCursorMove, hoverDeep, refreshMeasurement, handlePanMove, handleRotateMove, handleTextSelectMove, handleMarqueeMove }: {
  editor: Editor
  drag: Cell<DragState | null>
  pointerInside: Cell<boolean>
  lastPointer: Cell<{cx: number;cy: number} | null>
  cursorOverride: Cell<string | null>
  spaceHeld: Cell<boolean>
  getCoords: (event: MouseEvent) => {sx: number;sy: number;cx: number;cy: number}
  guideInput: ReturnType<typeof createGuideInput>
  hitFns: HitTestFns
  isEnabled: () => boolean
  canNavigate?: () => boolean
  onCursorMove?: (cx: number, cy: number) => void
  hoverDeep: (event?: MouseEvent) => boolean
  refreshMeasurement: () => void
  handlePanMove: (drag: DragPan, event: MouseEvent) => void
  handleRotateMove: (drag: DragRotate, cx: number, cy: number, constrain: boolean) => void
  handleTextSelectMove: (cx: number, cy: number) => void
  handleMarqueeMove: (drag: DragMarquee, cx: number, cy: number) => void
}) {
  // Dispatching the full drag union is intentionally centralized here.
  // eslint-disable-next-line complexity
  function onMouseMove(e: MouseEvent) {
    if (!isEnabled()) {
      if (drag.value?.type === 'pan' && canNavigate?.()) handlePanMove(drag.value, e)
      return
    }
    pointerInside.value = true
    const coords = getCoords(e)
    lastPointer.value = { cx: coords.cx, cy: coords.cy }
    if (onCursorMove) {
      onCursorMove(coords.cx, coords.cy)
    }

    if (editor.state.play && !drag.value) return

    if (!drag.value) {
      const { cx, cy } = coords
      updatePenHover(cx, cy, editor)
    }

    if (!drag.value) {
      const { cx, cy } = coords
      updateNodeEditHover(editor, cx, cy)
    }

    if (!drag.value && editor.state.activeTool === 'SELECT') {
      const { sx, sy, cx, cy } = coords
      const guideCursor = guideInput.updateHover(sx, sy)
      cursorOverride.value =
        guideCursor ??
        updateHoverCursor(
          cx,
          cy,
          editor,
          hitFns,
          editor.state.measurementMode === 'deep' || hoverDeep(e)
        )
      editor.setAutoLayoutHover(
        editor.state.measurementMode === 'off' ? resolveAutoLayoutHover(cx, cy, editor) : null
      )
    }

    if (!drag.value) return
    const d = drag.value

    if (d.type === 'pan') {
      handlePanMove(d, e)
      return
    }

    const { sx, sy, cx, cy } = getCoords(e)

    if (d.type === 'gradient') {
      d.update(sx, sy, e.shiftKey)
      return
    }

    if (d.type === 'guide') {
      const frameId = e.altKey && !d.guideId ? selectedTopLevelGuideFrameId(editor) : null
      guideInput.handleMove(
        d,
        sx,
        sy,
        cx,
        cy,
        frameId ? { frameId, deep: e.metaKey || e.ctrlKey } : undefined
      )
      return
    }

    if (d.type === 'rotate') {
      handleRotateMove(d, cx, cy, e.shiftKey)
      return
    }
    if (d.type === 'move') {
      handleMoveMove(d, cx, cy, sx, sy, editor, { ctrlKey: e.ctrlKey, shiftKey: e.shiftKey })
      return
    }
    if (d.type === 'text-select') {
      handleTextSelectMove(cx, cy)
      return
    }
    if (d.type === 'resize') {
      applyResize(d, cx, cy, e.shiftKey, editor, e.ctrlKey)
      return
    }

    if (d.type === 'pen-drag') {
      handlePenDragMove(d, cx, cy, spaceHeld.value, e, editor)
      return
    }

    if (d.type === 'edit-node' || d.type === 'edit-handle') {
      handleNodeEditMove(d, cx, cy, editor, e.altKey, e.metaKey || e.ctrlKey, e.shiftKey, e.ctrlKey)
      return
    }

    if (d.type === 'bend-handle') {
      handleBendHandleMove(d, cx, cy, e, editor)
      return
    }

    if (d.type === 'draw') {
      handleDrawMove(d, cx, cy, e.shiftKey)
      return
    }

    if (d.type === 'sketch') {
      d.update(cx, cy, e.shiftKey, penPressure(e))
      return
    }

    handleMarqueeMove(d, cx, cy)
  }

  function onMouseUp(event?: MouseEvent) {
    if (!drag.value) return
    const d = drag.value

    if (handleNodeEditPointerUp(drag, editor)) return

    if (d.type === 'guide') {
      guideInput.finish(d)
    } else if (d.type === 'move') handleMoveUp(d, editor)
    else if (d.type === 'text-select') {
      drag.value = null
      return
    } else if (d.type === 'resize') commitResizePreview(d, editor)
    else if (d.type === 'pen-drag') {
      const penState = editor.state.penState as
        | (typeof editor.state.penState & {
            pendingClose?: boolean
          })
        | null
      if (penState?.pendingClose) {
        editor.penCommit(true)
      }
      drag.value = null
      return
    } else if (d.type === 'rotate') {
      const preview = editor.state.rotationPreview
      if (preview?.nodeId === d.nodeId && preview.angle !== d.origRotation) {
        editor.updateNode(d.nodeId, { rotation: preview.angle })
        editor.commitRotation(d.nodeId, d.origRotation)
      }
      if (editor.state.rotationPreview === preview) editor.setRotationPreview(null)
    } else if (d.type === 'sketch') {
      if (!isEnabled()) d.cancel()
      else if (event) {
        const { cx, cy } = getCoords(event)
        d.update(cx, cy, event.shiftKey, penPressure(event))
      }
      d.commit()
    } else if (d.type === 'draw' || d.type === 'gradient') d.commit()
    else if (d.type === 'marquee') editor.setMarquee(null)

    drag.value = null
    cursorOverride.value = null
    refreshMeasurement()
  }

  return { onMouseMove, onMouseUp }
}
