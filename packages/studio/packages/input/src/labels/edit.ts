import { cell, type Cell } from '#input/runtime'

import type { Editor } from '@exec-studio/core/editor'
import type { SceneNode } from '@exec-studio/scene-graph'

export type CanvasLabelKind = 'section-title' | 'frame-title' | 'component-label'

export interface CanvasLabelEdit {
  nodeId: string
  kind: CanvasLabelKind
  value: string
}

export interface CanvasLabelEditController {
  edit: Cell<CanvasLabelEdit | null>
  start: (kind: CanvasLabelKind, node: SceneNode) => void
  update: (value: string) => void
  commit: () => void
  cancel: () => void
}

export function createCanvasLabelEdit(editor: Editor, changed?: () => void): CanvasLabelEditController {
  const edit = cell<CanvasLabelEdit | null>(null, changed)

  function start(kind: CanvasLabelKind, node: SceneNode) {
    edit.value = { nodeId: node.id, kind, value: node.name }
  }

  function update(value: string) {
    if (edit.value) edit.value = { ...edit.value, value }
  }

  function commit() {
    const current = edit.value
    if (!current) return
    const node = editor.graph.getNode(current.nodeId)
    if (node) {
      const value = current.value.trim() || node.name
      if (value !== node.name) editor.updateNodeWithUndo(node.id, { name: value }, 'Rename layer')
    }
    edit.value = null
  }

  function cancel() {
    edit.value = null
  }

  return { edit, start, update, commit, cancel }
}
