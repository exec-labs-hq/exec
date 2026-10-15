import type { Editor } from '@exec-studio/core/editor'
import { cell, createListenerScope } from './runtime'
import { createControllerSession } from './controller/session'
import { toolCursor } from './cursor'
import { attachTextEdit } from './text-edit/use'
import { attachCanvasDrop } from './drop/use'
import type { CanvasContextMenuEvent, CanvasInputController, CanvasInputHooks } from './types'

export function createCanvasInput(editor: Editor, hooks: CanvasInputHooks): CanvasInputController {
  const canvasRef = cell<HTMLCanvasElement | null>(null)
  const cursors = new Set<(cursor: string) => void>()
  const menus = new Set<(event: CanvasContextMenuEvent) => void>()
  let session: ReturnType<typeof createControllerSession> | null = null
  let dispose: (() => void) | null = null
  let settleTextDraft: (() => void) | null = null
  let lastCursor = toolCursor(editor.state.activeTool)

  function changed() {
    hooks.onChange?.()
    const cursor = toolCursor(editor.state.activeTool, session?.cursorOverride.value)
    if (cursor === lastCursor) return
    lastCursor = cursor
    for (const callback of cursors) callback(cursor)
  }
  function detach() {
    session?.cleanupInteractions()
    dispose?.()
    dispose = null
    settleTextDraft = null
    session = null
    canvasRef.value = null
    changed()
  }
  return {
    state: {
      get cursorOverride() {
        return session?.cursorOverride.value ?? null
      },
      get canvasLabelEdit() {
        return session?.canvasLabelEdit.value ?? null
      },
      get autoLayoutPaddingEdit() {
        return session?.autoLayoutPaddingEdit.value ?? null
      }
    },
    attach(canvas) {
      detach()
      canvasRef.value = canvas
      const scope = createListenerScope()
      dispose = scope.dispose
      session = createControllerSession(canvasRef, editor, hooks, scope, changed)
      settleTextDraft = attachTextEdit(canvasRef, editor, scope, hooks)
      attachCanvasDrop(canvasRef, editor, scope, hooks)
      scope.add(editor.onEditorEvent('tool:changed', changed))
      scope.listen(canvas, 'contextmenu', (event) => {
        if (!(hooks.isEnabled?.() ?? true)) return
        event.preventDefault()
        const rect = canvas.getBoundingClientRect()
        const screenPoint = {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top
        }
        const documentPoint = editor.screenToCanvas(screenPoint.x, screenPoint.y)
        for (const callback of menus) callback({ nativeEvent: event, screenPoint, documentPoint })
      })
      changed()
    },
    detach,
    settleInteractions() {
      settleTextDraft?.()
      session?.settleInteractions()
    },
    onCursorChange(callback) {
      cursors.add(callback)
      callback(toolCursor(editor.state.activeTool, session?.cursorOverride.value))
      return () => {
        cursors.delete(callback)
      }
    },
    onContextMenu(callback) {
      menus.add(callback)
      return () => {
        menus.delete(callback)
      }
    },
    updateCanvasLabelEdit(value) {
      session?.updateCanvasLabelEdit(value)
    },
    commitCanvasLabelEdit() {
      session?.commitCanvasLabelEdit()
    },
    cancelCanvasLabelEdit() {
      session?.cancelCanvasLabelEdit()
    },
    updateAutoLayoutPaddingEdit(value) {
      session?.updateAutoLayoutPaddingEdit(value)
    },
    commitAutoLayoutPaddingEdit(value) {
      session?.commitAutoLayoutPaddingEdit(value)
    },
    cancelAutoLayoutPaddingEdit() {
      session?.cancelAutoLayoutPaddingEdit()
    }
  }
}
