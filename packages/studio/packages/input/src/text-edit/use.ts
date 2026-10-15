import { cell, createListenerScope, type Cell, type ListenerScope } from '../runtime'

import type { Editor } from '@exec-studio/core/editor'

import { createTextClipboardActions } from './clipboard'
import { createCaretBlink, createTextCompositionHandlers, createTextEditActions } from './editing'
import { createTextFormattingActions } from './formatting'
import { createTextKeyDownHandler } from './keyboard'
import { createTextEditingSession } from './textarea'

/**
 * Bridges DOM text input and the editor's canvas text-editing model.
 *
 * This composable manages textarea-backed input, IME composition, caret
 * blinking, keyboard editing behavior, text formatting shortcuts, and syncing
 * text/style-run updates back into the scene graph.
 */
export function attachTextEdit(
  canvasRef: Cell<HTMLCanvasElement | null>,
  store: Editor,
  scope: ListenerScope,
  options?: { isEnabled?: () => boolean }
) {
  const textareaRef = cell<HTMLTextAreaElement | null>(null)
  const { resetBlink, stopBlink } = createCaretBlink(store)
  const {
    getEditingNode,
    insertText,
    replaceComposedText,
    restoreComposition,
    finishComposition,
    deleteText
  } = createTextEditActions(store)
  const { toggleBold, toggleItalic, toggleUnderline } = createTextFormattingActions(store)

  const { handleCopy, handleCut, handlePaste } = createTextClipboardActions({
    store,
    getEditingSession: () => ((options?.isEnabled?.() ?? true) ? textareaRef.value : null),
    insertText,
    deleteText,
    resetBlink
  })
  const {
    isComposing,
    onCompositionStart,
    onCompositionUpdate,
    onCompositionEnd,
    onInput,
    settleDraft,
    resetComposition
  } = createTextCompositionHandlers({
    textareaRef,
    getEditingNode,
    insertText,
    replaceComposedText,
    restoreComposition,
    finishComposition,
    resetBlink
  })

  const onKeyDown = createTextKeyDownHandler({
    store,
    canvasRef,
    getEditingNode,
    isComposing,
    insertText,
    deleteText,
    resetBlink,
    handleCopy,
    handleCut,
    handlePaste,
    toggleBold,
    toggleItalic,
    toggleUnderline
  })

  let focusFrame = 0
  scope.add(() => {
    if (focusFrame) cancelAnimationFrame(focusFrame)
  })
  scope.listen(canvasRef.value, 'mousedown', () => {
    if (focusFrame) cancelAnimationFrame(focusFrame)
    focusFrame = requestAnimationFrame(() => {
      focusFrame = 0
      if (store.state.editingTextId) textareaRef.value?.focus()
    })
  })

  scope.add(
    createTextEditingSession({
      store,
      textareaRef,
      resetBlink,
      stopBlink,
      resetComposition,
      isEnabled: options?.isEnabled,
      bindTextArea(el) {
        const listeners = createListenerScope()
        listeners.listen(el, 'input', onInput)
        listeners.listen(el, 'compositionstart', onCompositionStart)
        listeners.listen(el, 'compositionupdate', onCompositionUpdate)
        listeners.listen(el, 'compositionend', onCompositionEnd)
        listeners.listen(el, 'keydown', onKeyDown)
        return listeners.dispose
      }
    })
  )
  return settleDraft
}
