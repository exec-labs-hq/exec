import type { Editor } from '@exec-studio/core/editor'

import { handleMarqueeMove as handleMarqueeMoveAction } from '#input/transform/marquee'
import { handlePanMove as handlePanMoveAction } from '#input/transform/pan'
import {
  handleRotateMove as handleRotateMoveAction,
  tryStartRotation as tryStartRotationAction
} from '#input/transform/rotation'
import { handleTextSelectMove as handleTextSelectMoveAction } from '#input/transform/text-selection'
import type { DragMarquee, DragPan, DragRotate, DragState } from '#input/gestures/types'

type SetDrag = (drag: DragState) => void

export function createTransformInputActions(editor: Editor, setDrag: SetDrag) {
  function tryStartRotation(cx: number, cy: number): boolean {
    return tryStartRotationAction(editor, setDrag, cx, cy)
  }

  function handlePanMove(d: DragPan, e: MouseEvent) {
    handlePanMoveAction(editor, d, e)
  }

  function handleRotateMove(d: DragRotate, sx: number, sy: number, shiftKey: boolean) {
    handleRotateMoveAction(editor, d, sx, sy, shiftKey)
  }

  function handleTextSelectMove(cx: number, cy: number) {
    handleTextSelectMoveAction(editor, cx, cy)
  }

  function handleMarqueeMove(d: DragMarquee, cx: number, cy: number) {
    handleMarqueeMoveAction(editor, d, cx, cy)
  }

  return {
    tryStartRotation,
    handlePanMove,
    handleRotateMove,
    handleTextSelectMove,
    handleMarqueeMove
  }
}
