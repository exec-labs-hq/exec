import type { Editor } from '@exec-studio/core/editor'
import type { SceneNode } from '@exec-studio/scene-graph'

type TextClipboardOptions = {
  store: Editor
  getEditingSession: () => HTMLTextAreaElement | null
  insertText: (text: string, node: SceneNode) => void
  deleteText: (node: SceneNode, forward: boolean) => void
  resetBlink: () => void
}

export function createTextClipboardActions({
  store,
  getEditingSession,
  insertText,
  deleteText,
  resetBlink
}: TextClipboardOptions) {
  function handleCopy() {
    const editor = store.textEditor
    if (!editor) return
    const text = editor.getSelectedText()
    if (text) void navigator.clipboard.writeText(text)
  }

  function handleCut(node: SceneNode | null) {
    const editor = store.textEditor
    if (!editor || !node) return
    const text = editor.getSelectedText()
    if (text) {
      void navigator.clipboard.writeText(text)
      deleteText(node, false)
      resetBlink()
    }
  }

  async function handlePaste(node: SceneNode | null) {
    const editor = store.textEditor
    const session = getEditingSession()
    const graph = store.graph
    if (!editor || !node || !session) return
    try {
      const text = await navigator.clipboard.readText()
      if (
        getEditingSession() !== session ||
        store.textEditor !== editor ||
        store.graph !== graph ||
        store.state.editingTextId !== node.id ||
        graph.getNode(node.id) !== node
      )
        return
      if (text) {
        insertText(text, node)
        resetBlink()
      }
    } catch (error) {
      console.warn('Clipboard access denied:', error)
    }
  }

  return { handleCopy, handleCut, handlePaste }
}
