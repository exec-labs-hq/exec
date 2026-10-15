import type { Editor } from '@exec-studio/core/editor'
import type { Cell } from '../runtime'
import type { DragState } from '../gestures/types'
import type { HitTestFns } from '../gestures/select'
import { updateHoverCursor } from '../gestures/select'
import { resolveAutoLayoutHover } from '../gestures/auto-layout-hover'

export function createMeasurement({ editor, drag, pointerInside, lastPointer, cursorOverride, hitFns, isEnabled }: {
  editor: Editor
  drag: Cell<DragState | null>
  pointerInside: Cell<boolean>
  lastPointer: Cell<{cx: number; cy: number} | null>
  cursorOverride: Cell<string | null>
  hitFns: HitTestFns
  isEnabled: () => boolean
}) {
  let altHeld = false
  let metaHeld = false
  let controlHeld = false
  function canMeasure() {
    return (
      pointerInside.value &&
      !drag.value &&
      editor.state.activeTool === 'SELECT' &&
      editor.state.selectedIds.size > 0 &&
      !editor.state.editingTextId &&
      !editor.state.nodeEditState &&
      !editor.state.penState
    )
  }

  /** ⌘ or Ctrl held: hover reaches the deepest layer, the one a click would select, as in Figma. */
  function hoverDeep(e?: MouseEvent) {
    return e ? e.metaKey || e.ctrlKey : metaHeld || controlHeld
  }

  function refreshMeasurement() {
    const mode = altHeld && canMeasure() ? (metaHeld || controlHeld ? 'deep' : 'shallow') : 'off'
    editor.setMeasurementMode(mode)
    const pointer = lastPointer.value
    if (!pointer || drag.value || editor.state.activeTool !== 'SELECT' || !pointerInside.value)
      return
    cursorOverride.value = updateHoverCursor(
      pointer.cx,
      pointer.cy,
      editor,
      hitFns,
      mode === 'deep' || hoverDeep()
    )
    editor.setAutoLayoutHover(
      mode === 'off' ? resolveAutoLayoutHover(pointer.cx, pointer.cy, editor) : null
    )
  }

  function updateModifier(code: string, held: boolean) {
    if (!isEnabled()) return
    if (code === 'AltLeft' || code === 'AltRight') altHeld = held
    if (code === 'MetaLeft' || code === 'MetaRight') metaHeld = held
    if (code === 'ControlLeft' || code === 'ControlRight') controlHeld = held
    if (code.startsWith('Alt') || code.startsWith('Meta') || code.startsWith('Control')) {
      refreshMeasurement()
    }
  }

  function resetMeasurementModifiers() {
    altHeld = false
    metaHeld = false
    controlHeld = false
    editor.setMeasurementMode('off')
  }

  return { refreshMeasurement, updateModifier, resetMeasurementModifiers, hoverDeep }
}
