import type { Cell } from '#input/runtime'

import type { Editor } from '@exec-studio/core/editor'

export function createHiddenTextArea() {
  const textarea = document.createElement('textarea')
  textarea.setAttribute('aria-hidden', 'true')
  textarea.tabIndex = -1
  textarea.className = 'fixed left-0 top-0 h-px w-px opacity-0'
  document.body.appendChild(textarea)
  return textarea
}

export function createTextEditingSession({
  store,
  textareaRef,
  resetBlink,
  stopBlink,
  resetComposition,
  isEnabled,
  bindTextArea
}: {
  store: Editor
  textareaRef: Cell<HTMLTextAreaElement | null>
  resetBlink: () => void
  stopBlink: () => void
  resetComposition: () => void
  isEnabled?: () => boolean
  bindTextArea: (el: HTMLTextAreaElement) => () => void
}) {
  let editingId: string | null = null
  let disposeTextArea: (() => void) | null = null
  function clear() {
    disposeTextArea?.()
    disposeTextArea = null
    stopBlink()
    textareaRef.value?.remove()
    textareaRef.value = null
    resetComposition()
    editingId = null
  }
  function synchronize() {
    const id = (isEnabled?.() ?? true) ? store.state.editingTextId : null
    if (id === editingId) return
    clear()
    editingId = id
    if (!id) return
    const el = createHiddenTextArea()
    textareaRef.value = el
    disposeTextArea = bindTextArea(el)
    el.focus()
    resetBlink()
  }
  const unsubscribe = (['render:requested', 'page:changed', 'graph:replaced', 'history:changed', 'selection:changed'] as const)
    .map(event => store.onEditorEvent(event, synchronize))
  synchronize()
  return () => {
    for (const off of unsubscribe) off()
    clear()
  }
}
