import { startPanDrag } from '../gestures/pan'
import type { Editor } from '@exec-studio/core/editor'
import { createCanvasHitTests } from '../surface/overlays'
import { createGuideInput } from '../guides/input'
import { createCanvasLabelEdit } from '../labels/edit'
import { createCanvasPointer } from '../pointer'
import { createTextEditInput } from '../text-edit/input'
import { handleToolMouseDown } from '../tools/input'
import { createCanvasTransformInput } from '../transform/input'
import { createClickCounter } from '../gestures/click-count'
import { useSpaceHeld } from '../gestures/space-key'
import type { DragState } from '../gestures/types'
import { cell, type Cell, type ListenerScope } from '../runtime'
import type { CanvasInputHooks } from '../types'
import { createMeasurement } from './measurement'
import { createPaddingEdit } from './padding'
import { createPointerFlow } from './pointer-flow'
import { bindControllerEvents } from './events'
import { cancelMovePreview } from '../gestures/move/commit'
import { cancelResizePreview } from '../gestures/resize/cancel'

export function createControllerSession(
  canvasRef: Cell<HTMLCanvasElement | null>,
  editor: Editor,
  hooks: CanvasInputHooks,
  scope: ListenerScope,
  changed: () => void
) {
  const { hitTestSectionTitle, hitTestComponentLabel, hitTestFrameTitle } = createCanvasHitTests(
    editor,
    () => editor.renderer
  )
  const { onCursorMove, onActivate } = hooks
  const isEnabled = hooks.isEnabled ?? (() => true)
  const graph = editor.graph
  const drag = cell<DragState | null>(null, () => {
    const type = drag.value?.type
    editor.setTransforming(type === 'move' || type === 'resize' || type === 'rotate')
    changed()
  })
  const canvasLabelEdit = createCanvasLabelEdit(editor, changed)
  const cursorOverride = cell<string | null>(null, changed)
  /** Whether the primary button is held on a preview control, such as a slider thumb. */
  const autoLayoutPaddingEdit = cell<{
    nodeId: string
    side: 'top' | 'right' | 'bottom' | 'left'
    value: number
    previous: number
  } | null>(null, changed)
  const selectedIdsBeforeClickSequence = cell<ReadonlySet<string>>(new Set())
  const lastPointer = cell<{ cx: number; cy: number } | null>(null)
  const pointerInside = cell(false)
  const spaceHeld = useSpaceHeld(scope, canvasRef.value)
  const { recordClick, getClickCount } = createClickCounter()

  const { getCoords, canvasToLocal, hitTestInScope, hitFns } = createCanvasPointer(
    canvasRef,
    editor,
    hitTestSectionTitle,
    hitTestComponentLabel,
    hitTestFrameTitle
  )

  const { refreshMeasurement, updateModifier, resetMeasurementModifiers, hoverDeep } =
    createMeasurement({
      editor,
      drag,
      pointerInside,
      lastPointer,
      cursorOverride,
      hitFns,
      isEnabled
    })

  function setDrag(d: DragState) {
    editor.setMeasurementMode('off')
    drag.value = d
    // The closed hand shows from mouse-down; mouse-up clears every drag override.
    if (d.type === 'pan') cursorOverride.value = 'grabbing'
  }

  const guideInput = createGuideInput({
    canvasRef,
    editor,
    getShowRulers: hooks.getShowRulers,
    canvasToLocal,
    setDrag,
    setCursor: (cursor) => {
      cursorOverride.value = cursor
    }
  })

  const { handleTextEditClick, onDblClick: onTextDblClick } = createTextEditInput({
    editor,
    getCoords,
    hitTestInScope,
    hitTestSectionTitle,
    hitTestComponentLabel,
    hitTestFrameTitle,
    getClickCount,
    wasSelectedBeforeClickSequence: (id) => selectedIdsBeforeClickSequence.value.has(id),
    onEditCanvasLabel: canvasLabelEdit.start,
    setDrag
  })

  const {
    tryStartRotation,
    handlePanMove,
    handleRotateMove,
    handleTextSelectMove,
    handleMarqueeMove
  } = createCanvasTransformInput(editor, setDrag)

  const {
    startAutoLayoutPaddingEdit,
    updateAutoLayoutPaddingEdit,
    commitAutoLayoutPaddingEdit,
    cancelAutoLayoutPaddingEdit
  } = createPaddingEdit(editor, getCoords, autoLayoutPaddingEdit)

  function onDblClick(e: MouseEvent) {
    if (!isEnabled() || editor.state.play) return
    if (startAutoLayoutPaddingEdit(e)) return
    onTextDblClick(e)
  }

  function onMouseDown(e: MouseEvent) {
    onActivate?.()
    if (!isEnabled()) {
      if (hooks.canNavigate?.() && (e.button === 1 || (e.button === 0 && editor.state.activeTool === 'HAND')))
        startPanDrag(e, setDrag, editor)
      return
    }
    // Preview: controls live in islands above the canvas; the canvas itself only pans.
    if (editor.state.play && e.button === 0 && editor.state.activeTool !== 'HAND') {
      e.preventDefault()
      return
    }
    editor.setMeasurementMode('off')
    const paddingEdit = autoLayoutPaddingEdit.value
    if (paddingEdit) {
      commitAutoLayoutPaddingEdit(paddingEdit.value)
    }
    if (!editor.state.editingTextId) canvasRef.value?.focus()
    editor.setHoveredNode(null)
    const { sx, sy, cx, cy } = getCoords(e)
    if (e.button === 0 && guideInput.tryStartExisting(sx, sy, e.altKey)) {
      e.preventDefault()
      return
    }
    if (e.button === 0 && guideInput.tryStartFromRuler(sx, sy, cx, cy)) {
      e.preventDefault()
      return
    }
    editor.setSelectedGuide(null)

    const selectedIdsBeforeMouseDown = new Set(editor.state.selectedIds)
    const clickCount = recordClick(sx, sy)
    if (clickCount === 1) selectedIdsBeforeClickSequence.value = selectedIdsBeforeMouseDown
    handleToolMouseDown({
      event: e,
      cx,
      cy,
      sx,
      sy,
      editor,
      hitFns,
      cursorOverride,
      setDrag,
      tryStartRotation,
      handleTextEditClick,
      sketchStyle: hooks.sketchStyle,
      getToolLocked: hooks.getToolLocked
    })
  }

  const { onMouseMove, onMouseUp } = createPointerFlow({
    editor,
    drag,
    pointerInside,
    lastPointer,
    cursorOverride,
    spaceHeld,
    getCoords,
    guideInput,
    hitFns,
    isEnabled,
    canNavigate: hooks.canNavigate,
    onCursorMove,
    hoverDeep,
    refreshMeasurement,
    handlePanMove,
    handleRotateMove,
    handleTextSelectMove,
    handleMarqueeMove
  })

  function clearTransientInteractionFeedback() {
    editor.setSnapGuides([])
    editor.setLayoutInsertIndicator(null)
    editor.setDropTarget(null)
    guideInput.clearHoverAndPreview()
  }

  function cancelPointerInteraction() {
    if (drag.value?.type === 'move' && editor.graph === graph) cancelMovePreview(drag.value, editor)
    if (drag.value?.type === 'resize' && editor.graph === graph)
      cancelResizePreview(drag.value, editor)
    if (drag.value?.type === 'marquee') editor.setMarquee(null)
    if (drag.value?.type === 'rotate') {
      const rotation = drag.value
      drag.value = null
      if (editor.state.rotationPreview?.nodeId === rotation.nodeId) editor.setRotationPreview(null)
    }
    if (drag.value?.type === 'draw' || drag.value?.type === 'gradient' || drag.value?.type === 'sketch') {
      const drawing = drag.value
      drag.value = null
      drawing.cancel()
    }
    if (
      drag.value?.type === 'edit-node' ||
      drag.value?.type === 'edit-handle' ||
      drag.value?.type === 'bend-handle'
    ) {
      const methods = editor as Editor & {
        nodeEditCancelDrag?: () => void
      }
      methods.nodeEditCancelDrag?.()
    }
    drag.value = null
    cursorOverride.value = null
    clearTransientInteractionFeedback()
  }

  const releasePointerCaptures = bindControllerEvents({
    canvasRef,
    editor,
    drag,
    pointerInside,
    cursorOverride,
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
  })

  return {
    drag,
    cursorOverride,
    canvasLabelEdit: canvasLabelEdit.edit,
    autoLayoutPaddingEdit,
    updateCanvasLabelEdit: canvasLabelEdit.update,
    commitCanvasLabelEdit: canvasLabelEdit.commit,
    cancelCanvasLabelEdit: canvasLabelEdit.cancel,
    updateAutoLayoutPaddingEdit,
    commitAutoLayoutPaddingEdit,
    cancelAutoLayoutPaddingEdit,
    settleInteractions() {
      const gesture = drag.value
      if (gesture?.type === 'sketch') {
        drag.value = null
        gesture.commit()
      }
      cancelPointerInteraction()
      releasePointerCaptures()
      if (editor.state.penState) editor.penCancel()
      if (editor.state.editingTextId) editor.commitTextEdit()
      editor.flushNudge()
      canvasLabelEdit.commit()
      const padding = autoLayoutPaddingEdit.value
      if (padding) commitAutoLayoutPaddingEdit(padding.value)
      pointerInside.value = false
      resetMeasurementModifiers()
      editor.setTransforming(false)
    },
    cleanupInteractions() {
      canvasLabelEdit.cancel()
      cancelAutoLayoutPaddingEdit()
      cancelPointerInteraction()
      pointerInside.value = false
      resetMeasurementModifiers()
      editor.setTransforming(false)
    }
  }
}
