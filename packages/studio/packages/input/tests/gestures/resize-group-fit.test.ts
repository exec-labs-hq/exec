import { expect, test } from 'vitest'

import { createEditor } from '@exec-studio/core/editor'
import { fitEnclosingGroups } from '@exec-studio/scene-graph'

import { applyResize, commitResizePreview } from '#input/gestures/resize'
import type { DragResize } from '#input/gestures/types'

/** An image in a group fitted to it, resized with the real gesture by dragging its south-east handle in. */
function resizeImageInGroup() {
  const editor = createEditor()
  const page = editor.state.currentPageId
  const group = editor.graph.createNode('GROUP', page, { x: 100, y: 100, width: 100, height: 100 })
  const image = editor.graph.createNode('RECTANGLE', group.id, { x: 0, y: 0, width: 320, height: 180 })
  fitEnclosingGroups(editor.graph, [group.id])
  const drag: DragResize = {
    type: 'resize',
    handle: 'se',
    startX: 420,
    startY: 280,
    origRect: { x: 0, y: 0, width: 320, height: 180 },
    nodeId: image.id,
    origVectorNetwork: null,
    origFillGeometry: [],
    origStrokeGeometry: [],
    origDerivedTextGlyphs: null,
    origStrokes: [],
    origTextPathData: null,
    origTextPathBox: null,
    origChildren: null
  }
  applyResize(drag, 380, 253, false, editor)
  commitResizePreview(drag, editor)
  const size = (id: string) => {
    const { width, height } = editor.graph.getNode(id)!
    return { width, height }
  }
  return { editor, size, group: group.id, image: image.id }
}

test('a group refits to a layer resized inside it, so its selection box matches the layer', () => {
  const { editor, size, group, image } = resizeImageInGroup()
  try {
    expect(size(image)).toEqual({ width: 280, height: 153 })
    expect(size(group)).toEqual({ width: 280, height: 153 })
  } finally {
    editor.dispose()
  }
})

test('one undo brings back both the layer and its group', () => {
  const { editor, size, group, image } = resizeImageInGroup()
  try {
    editor.undoAction()
    expect(size(image)).toEqual({ width: 320, height: 180 })
    expect(size(group)).toEqual({ width: 320, height: 180 })
  } finally {
    editor.dispose()
  }
})
