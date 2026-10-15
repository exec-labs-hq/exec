// Extracted from upstream open-pencil 1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c,
// packages/vue/src/primitives/LayerTree/useLayerDrag.ts (staged sha256 56ad73385436eb9a237f0f58ce7d3d0f8449ba2e409270a8402c50940bb6f6ce).
// Retained spans (inclusive): 14, 25, 116-118, 120, 122-127, 129-138, 140-142.
// Adaptations: package rename (line 14); `TreeInstruction` right-hand side (line 25) is the Exec-local interface below;
// lines 113-115 (Atlaskit data extraction) are replaced by the function parameters; lines 140-142 are byte-for-byte and write `.value`
// on the structural handles passed as parameters named draggingId, instruction and instructionTargetId.
import type { Editor } from '@exec-studio/core/editor'

/** Structural mutable cell; a Vue Ref<T> is structurally {value: T}. No Vue import. */
export interface ValueHandle<T> {
  value: T
}
/** Exec-local stand-in for upstream LayerDragInstruction (context.ts is outside the approved rows). */
export interface LayerDropInstruction {
  type: 'reorder-above' | 'reorder-below' | 'make-child' | 'reparent' | 'instruction-blocked'
}

type TreeInstruction = LayerDropInstruction

export function applyLayerDrop(
  editor: Editor,
  sourceId: string | null | undefined,
  targetId: string | null | undefined,
  rawInstruction: LayerDropInstruction | null | undefined,
  draggingId: ValueHandle<string | null>,
  instruction: ValueHandle<LayerDropInstruction | null>,
  instructionTargetId: ValueHandle<string | null>,
  onMakeChildDrop?: (targetId: string) => void
): void {
  if (!rawInstruction || rawInstruction.type === 'instruction-blocked') return
  const inst = rawInstruction as TreeInstruction
  if (!sourceId || !targetId) return

  if (editor.graph.isDescendant(targetId, sourceId)) return

  const targetNode = editor.graph.getNode(targetId)
  if (!targetNode) return
  const targetParentId = targetNode.parentId ?? editor.state.currentPageId
  const targetParent = editor.graph.getNode(targetParentId)
  if (!targetParent) return
  const targetIndex = targetParent.childIds.indexOf(targetId)

  if (inst.type === 'reorder-above') {
    editor.reorderChildWithUndo(sourceId, targetParentId, targetIndex)
  } else if (inst.type === 'reorder-below') {
    editor.reorderChildWithUndo(sourceId, targetParentId, targetIndex + 1)
  } else {
    const container = editor.graph.getNode(targetId)
    if (!container || !editor.graph.isContainer(targetId)) return
    editor.reorderChildWithUndo(sourceId, targetId, container.childIds.length)
    onMakeChildDrop?.(targetId)
  }

  draggingId.value = null
  instruction.value = null
  instructionTargetId.value = null
}
