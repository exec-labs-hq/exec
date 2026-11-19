import type { Cell } from '#input/runtime'

import type { Editor } from '@exec-studio/core/editor'

export function createHiddenTextArea(owner: Document = document) {
  const textarea = owner.createElement('textarea')
  textarea.setAttribute('aria-hidden', 'true')
  textarea.tabIndex = -1
  textarea.className = 'fixed left-0 top-0 h-px w-px opacity-0'
  owner.body.appendChild(textarea)
  return textarea
}

export function createTextEditingSession({
  store,
  textareaRef,
  resetBlink,
  stopBlink,
  resetComposition,
  isEnabled,
  bindTextArea,
  ownerDocument
}: {
  store: Editor
  textareaRef: Cell<HTMLTextAreaElement | null>
  resetBlink: () => void
  stopBlink: () => void
  resetComposition: () => void
  isEnabled?: () => boolean
  bindTextArea: (el: HTMLTextAreaElement) => () => void
  /** The document that displays the canvas, read when editing starts. Defaults to the page. */
  ownerDocument?: () => Document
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
    const el = createHiddenTextArea(ownerDocument?.())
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
