import type { Editor } from '@exec-studio/core/editor'
import type { Cell, ListenerScope } from '../runtime'
import type { DragState } from '../gestures/types'
import type { createGuideInput } from '../guides/input'
import { setupPanZoom } from '../gestures/pan-zoom'
import { windowOf } from '../surface/owner-realm'

export function bindControllerEvents({
  canvasRef,
  editor,
  drag,
  pointerInside,
  cursorOverride: _cursorOverride,
  scope,
  guideInput,
  onDblClick,
  onMouseDown,
  onMouseMove,
  onMouseUp,
  isEnabled,
  updateModifier,
  resetMeasurementModifiers,
  cancelPointerInteraction
}: {
  canvasRef: Cell<HTMLCanvasElement | null>
  editor: Editor
  drag: Cell<DragState | null>
  pointerInside: Cell<boolean>
  cursorOverride: Cell<string | null>
  scope: ListenerScope
  guideInput: ReturnType<typeof createGuideInput>
  onDblClick: (event: MouseEvent) => void
  onMouseDown: (event: MouseEvent) => void
  onMouseMove: (event: MouseEvent) => void
  onMouseUp: (event?: MouseEvent) => void
  isEnabled: () => boolean
  updateModifier: (code: string, held: boolean) => void
  resetMeasurementModifiers: () => void
  cancelPointerInteraction: () => void
}) {
  const captures = new Set<number>()
  let pen: number | null = null
  const view = windowOf(canvasRef.value)
  function releasePointerCaptures() {
    for (const id of captures)
      if (canvasRef.value?.hasPointerCapture(id)) canvasRef.value.releasePointerCapture(id)
    captures.clear()
    pen = null
  }
  scope.add(releasePointerCaptures)

  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0) return
    if (e.pointerType === 'pen' && editor.state.activeTool === 'DRAW' && pen === null) {
      e.preventDefault()
      pen = e.pointerId
      onMouseDown(e)
    } else if (e.pointerType !== 'mouse') return
    canvasRef.value?.setPointerCapture(e.pointerId)
    captures.add(e.pointerId)
  }

  function onPointerUp(e: PointerEvent) {
    captures.delete(e.pointerId)
    if (e.pointerType !== 'mouse' && e.pointerId !== pen) return
    if (e.pointerId === pen) pen = null
    onMouseUp(e)
    if (canvasRef.value?.hasPointerCapture(e.pointerId)) {
      canvasRef.value.releasePointerCapture(e.pointerId)
    }
  }

  function onPointerCancel(e: PointerEvent) {
    captures.delete(e.pointerId)
    if (e.pointerType !== 'mouse' && e.pointerId !== pen) return
    if (e.pointerId === pen) pen = null
    cancelPointerInteraction()
    if (canvasRef.value?.hasPointerCapture(e.pointerId)) {
      canvasRef.value.releasePointerCapture(e.pointerId)
    }
  }

  scope.listen(canvasRef.value, 'pointerdown', onPointerDown)
  scope.listen(canvasRef.value, 'pointermove', (event) => {
    if (event.pointerId === pen) onMouseMove(event)
  })
  scope.listen(canvasRef.value, 'pointerup', onPointerUp)
  scope.listen(canvasRef.value, 'pointercancel', onPointerCancel)
  scope.listen(canvasRef.value, 'dblclick', onDblClick)
  scope.listen(canvasRef.value, 'mousedown', onMouseDown)
  scope.listen(canvasRef.value, 'mousemove', onMouseMove)
  scope.listen(canvasRef.value, 'mouseup', onMouseUp)
  scope.listen(view, 'keydown', (event) => {
    const target = event.target as HTMLElement | null
    if (
      !isEnabled() ||
      event.isComposing ||
      target?.isContentEditable ||
      target?.closest?.('input,textarea,select')
    )
      return
    if (!guideInput.deleteSelected(event)) updateModifier(event.code, true)
  })
  scope.listen(view, 'keyup', (event) => updateModifier(event.code, false))
  scope.listen(
    view,
    'keydown',
    (event) => {
      if (event.code !== 'Escape' || event.isComposing || !isEnabled()) return
      const type = drag.value?.type
      if (type !== 'draw' && type !== 'gradient' && type !== 'rotate' && type !== 'sketch') return
      event.preventDefault()
      event.stopImmediatePropagation()
      cancelPointerInteraction()
    },
    { capture: true }
  )
  // Space during a move keeps layers in their parents, as in Figma, instead of switching to the hand.
  function holdParentsDuringMove(event: KeyboardEvent, held: boolean) {
    if (event.code !== 'Space' || drag.value?.type !== 'move' || !isEnabled()) return
    event.preventDefault()
    event.stopImmediatePropagation()
    drag.value.keepParents = held
    if (held) editor.setDropTarget(null)
  }
  scope.listen(view, 'keydown', (event) => holdParentsDuringMove(event, true), {
    capture: true
  })
  scope.listen(view, 'keyup', (event) => holdParentsDuringMove(event, false), {
    capture: true
  })
  scope.listen(view, 'blur', () => {
    resetMeasurementModifiers()
    cancelPointerInteraction()
  })
  scope.listen(canvasRef.value, 'mouseleave', () => {
    pointerInside.value = false
    if (!isEnabled()) return
    editor.setMeasurementMode('off')
    if (!drag.value) {
      editor.setHoveredNode(null)
      editor.setHoveredGuide(null)
    }
  })
  scope.listen(
    view,
    'mouseup',
    (event) => {
      if (drag.value) onMouseUp(event)
    },
    { capture: true }
  )

  const stopRotationListener = editor.onEditorEvent('rotation:preview-changed', (preview) => {
    if (drag.value?.type === 'rotate' && preview?.nodeId !== drag.value.nodeId)
      cancelPointerInteraction()
  })
  const stopToolListener = editor.onEditorEvent('tool:changed', () => {
    if (!isEnabled()) return
    editor.setMeasurementMode('off')
    cancelPointerInteraction()
  })
  const stopPlayListeners = (['selection:changed', 'page:changed', 'graph:replaced'] as const).map(
    (event) =>
      editor.onEditorEvent(event, () => {
        if (drag.value?.type === 'draw' || drag.value?.type === 'rotate' || drag.value?.type === 'sketch')
          cancelPointerInteraction()
      })
  )
  scope.add(stopRotationListener)
  scope.add(stopToolListener)
  for (const stop of stopPlayListeners) scope.add(stop)
  setupPanZoom(canvasRef, editor, drag, onMouseDown, onMouseMove, onMouseUp, scope)
  return releasePointerCaptures
}
