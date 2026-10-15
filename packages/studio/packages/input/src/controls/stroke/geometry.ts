// Extracted from upstream open-pencil 1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c,
// packages/vue/src/controls/stroke/helpers.ts (staged sha256 5fc9532b84d296dc6c07c0d3f65a2fd1c169865acebf5096ad38c7a78a1f1ecd).
// Retained spans (inclusive): 25-43, 50-55, 77-135. Adaptations: package renames; `nodes: ComputedRef<SceneNode[]>` (line 79)
// became the structural `{ readonly value: SceneNode[] }`. StrokeGeometryStateInput (45-48) and createStrokeGeometryState (57-75) are excluded.
import { BLACK } from '@exec-studio/core/constants'
import type { Editor } from '@exec-studio/core/editor'
import { cloneVectorNetwork } from '@exec-studio/scene-graph'
import type { SceneNode, Stroke, StrokeCap, StrokeJoin } from '@exec-studio/scene-graph'

export const STROKE_CAP_VALUES: StrokeCap[] = [
  'NONE',
  'ROUND',
  'SQUARE',
  'ARROW_LINES',
  'ARROW_EQUILATERAL'
]

export function isStrokeCapValue(value: string): value is StrokeCap {
  return (STROKE_CAP_VALUES as string[]).includes(value)
}
export const DEFAULT_STROKE: Stroke = {
  type: 'SOLID',
  color: BLACK,
  weight: 1,
  opacity: 1,
  visible: true,
  align: 'CENTER'
}

export interface StrokeGeometryActions {
  setCap: (value: StrokeCap) => void
  setJoin: (value: StrokeJoin) => void
  updateMiterLimit: (value: number) => void
  commitMiterLimit: (value: number) => void
}

export function createStrokeGeometryActions(
  editor: Editor,
  nodes: { readonly value: SceneNode[] }
): StrokeGeometryActions {
  const originalMiterLimits = new Map<string, number>()

  function runForSelection(label: string, action: (node: SceneNode) => void) {
    const selected = nodes.value
    const run = () => selected.forEach(action)
    if (selected.length > 1) editor.undo.runBatch(label, run)
    else run()
  }

  function setCap(value: StrokeCap) {
    runForSelection('Change stroke cap', (node) => {
      const changes: Partial<SceneNode> = {
        strokeCap: value,
        strokes: node.strokes.map((stroke) => ({ ...stroke, cap: value }))
      }
      // The picker speaks for the whole path: stale per-vertex overrides would
      // silently win over the chosen cap on imported one-ended arrows.
      if (node.vectorNetwork?.vertices.some((vertex) => vertex.strokeCap)) {
        const network = cloneVectorNetwork(node.vectorNetwork)
        for (const vertex of network.vertices) delete vertex.strokeCap
        changes.vectorNetwork = network
      }
      editor.updateNodeWithUndo(node.id, changes, 'Change stroke cap')
    })
  }

  function setJoin(value: StrokeJoin) {
    runForSelection('Change stroke join', (node) => {
      editor.updateNodeWithUndo(
        node.id,
        { strokeJoin: value, strokes: node.strokes.map((stroke) => ({ ...stroke, join: value })) },
        'Change stroke join'
      )
    })
  }

  function updateMiterLimit(value: number) {
    for (const node of nodes.value) {
      if (!originalMiterLimits.has(node.id)) originalMiterLimits.set(node.id, node.strokeMiterLimit)
      editor.updateNode(node.id, { strokeMiterLimit: Math.max(1, value) })
    }
  }

  function commitMiterLimit(value: number) {
    if (originalMiterLimits.size === 0) updateMiterLimit(value)
    runForSelection('Change stroke miter limit', (node) => {
      const previous = originalMiterLimits.get(node.id)
      if (previous === undefined) return
      editor.commitNodeUpdate(node.id, { strokeMiterLimit: previous }, 'Change stroke miter limit')
    })
    originalMiterLimits.clear()
  }

  return { setCap, setJoin, updateMiterLimit, commitMiterLimit }
}
