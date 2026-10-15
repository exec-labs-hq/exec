import type { Cell } from '#input/runtime'

import type { Editor } from '@exec-studio/core/editor'

import { startPenInput } from '#input/pen/input'
import { startShapeDraw, startTextDraw } from '#input/gestures/draw'
import { startPanDrag } from '#input/gestures/pan'
import { handleSelectDown } from '#input/gestures/select'
import { isContextPress, selectForContextMenu } from '#input/gestures/select/context-press'
import type { HitTestFns } from '#input/gestures/select'
import type { DragState } from '#input/gestures/types'

type ToolMouseDownOptions = {
  event: MouseEvent
  cx: number
  cy: number
  sx: number
  sy: number
  editor: Editor
  hitFns: HitTestFns
  cursorOverride: Cell<string | null>
  setDrag: (d: DragState) => void
  tryStartRotation: (cx: number, cy: number) => boolean
  handleTextEditClick: (cx: number, cy: number, shiftKey: boolean) => boolean
}

export { startPanDrag }

export function handleToolMouseDown({
  event,
  cx,
  cy,
  sx,
  sy,
  editor,
  hitFns,
  cursorOverride,
  setDrag,
  tryStartRotation,
  handleTextEditClick
}: ToolMouseDownOptions) {
  const tool = editor.state.activeTool

  if (isContextPress(event)) {
    selectForContextMenu(event, cx, cy, editor, hitFns)
    return
  }

  if (event.button === 1 || tool === 'HAND') {
    startPanDrag(event, setDrag, editor)
    return
  }

  if (tool === 'SELECT') {
    handleSelectDown(
      event,
      cx,
      cy,
      sx,
      sy,
      editor,
      hitFns,
      tryStartRotation,
      handleTextEditClick,
      setDrag
    )
    return
  }

  if (tool === 'PEN') {
    startPenInput(event, cx, cy, editor, setDrag, cursorOverride)
    return
  }

  if (tool === 'TEXT') {
    startTextDraw(cx, cy, editor, setDrag)
    return
  }

  startShapeDraw(cx, cy, editor, setDrag)
}
