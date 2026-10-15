// Extracted from upstream open-pencil 1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c,
// packages/vue/src/controls/layout/helpers.ts (staged sha256 aa00ef90f894ab28eb2478abe95b608e21c17a90ddd34c004f8c8e06b8823aed).
// Retained spans (inclusive): 25, 87-91, 93-120. Adaptations: package rename; `node: ComputedRef<SceneNode | null>`
// became the structural `{ readonly value: SceneNode | null }`. No statement changed.
import type { Editor } from '@exec-studio/core/editor'
import type { GridTrack, SceneNode } from '@exec-studio/scene-graph'

type GridTrackProp = 'gridTemplateColumns' | 'gridTemplateRows'

export function trackLabel(track: GridTrack): string {
  if (track.sizing === 'FR') return `${track.value}fr`
  if (track.sizing === 'FIXED') return `${track.value}px`
  return 'Auto'
}

export function createGridTrackActions(editor: Editor, node: { readonly value: SceneNode | null }) {
  function updateGridTrack(prop: GridTrackProp, index: number, updates: Partial<GridTrack>) {
    if (!node.value) return
    const tracks = [...node.value[prop]]
    tracks[index] = { ...tracks[index], ...updates }
    editor.updateNodeWithUndo(node.value.id, { [prop]: tracks }, 'Change grid track')
  }

  function addTrack(prop: GridTrackProp) {
    if (!node.value) return
    editor.updateNodeWithUndo(
      node.value.id,
      { [prop]: [...node.value[prop], { sizing: 'FR' as const, value: 1 }] },
      'Add grid track'
    )
  }

  function removeTrack(prop: GridTrackProp, index: number) {
    if (!node.value) return
    editor.updateNodeWithUndo(
      node.value.id,
      { [prop]: node.value[prop].filter((_: GridTrack, i: number) => i !== index) },
      'Remove grid track'
    )
  }

  return { updateGridTrack, addTrack, removeTrack }
}
