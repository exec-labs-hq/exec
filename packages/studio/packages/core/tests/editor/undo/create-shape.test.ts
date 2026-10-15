import { describe, test, expect } from 'bun:test'

import { getNodeOrThrow } from '#core-tests/helpers/assert'

import { createEditor, type Editor } from '@exec-studio/core/editor'
import { UndoManager, type SceneNode } from '@exec-studio/scene-graph'

describe('create shape undo/redo', () => {
  test('batched create+resize undoes in one step', () => {
    const editor = createEditor()

    // Simulate draw tool: batch(create + resize)
    editor.undo.beginBatch('Create shape')
    const id = editor.createShape('RECTANGLE', 100, 100, 0, 0)
    editor.graph.updateNode(id, { x: 100, y: 100, width: 200, height: 150 })
    editor.commitResize(id, { x: 100, y: 100, width: 0, height: 0 })
    editor.undo.commitBatch()

    expect(getNodeOrThrow(editor.graph, id).width).toBe(200)
    expect(getNodeOrThrow(editor.graph, id).height).toBe(150)

    // Single undo removes the shape entirely
    editor.undo.undo()
    expect(editor.graph.getNode(id)).toBeUndefined()

    // Single redo restores with full dimensions
    editor.undo.redo()
    const restored = getNodeOrThrow(editor.graph, id)
    expect(restored.width).toBe(200)
    expect(restored.height).toBe(150)
    expect(restored.x).toBe(100)
    expect(restored.y).toBe(100)
  })

  test('redo after create+move+duplicate restores correct state', () => {
    const editor = createEditor()

    // Create shape via draw tool (batched)
    editor.undo.beginBatch('Create shape')
    const id = editor.createShape('RECTANGLE', 50, 50, 0, 0)
    editor.graph.updateNode(id, { x: 50, y: 50, width: 120, height: 80 })
    editor.commitResize(id, { x: 50, y: 50, width: 0, height: 0 })
    editor.undo.commitBatch()

    // Move it
    editor.select([id])
    editor.graph.updateNode(id, { x: 200, y: 200 })
    editor.commitMove(new Map([[id, { x: 50, y: 50 }]]))

    // Undo move
    editor.undo.undo()
    expect(getNodeOrThrow(editor.graph, id).x).toBe(50)

    // Undo create (single step)
    editor.undo.undo()
    expect(editor.graph.getNode(id)).toBeUndefined()

    // Redo create (single step, full dimensions)
    editor.undo.redo()
    expect(getNodeOrThrow(editor.graph, id).width).toBe(120)

    // Redo move
    editor.undo.redo()
    expect(getNodeOrThrow(editor.graph, id).x).toBe(200)
  })
})

type VectorSnapshot = Pick<SceneNode, 'id' | 'type' | 'name' | 'vectorNetwork' | 'fills' | 'strokes'>

function vectorSnapshots(editor: Editor): VectorSnapshot[] {
  return editor.graph.getChildren(editor.state.currentPageId)
    .filter((node) => node.type === 'VECTOR')
    .map(({ id, type, name, vectorNetwork, fills, strokes }) =>
      structuredClone({ id, type, name, vectorNetwork, fills, strokes }))
}

test('pen creates its final path in one history step and restores it on redo', () => {
  let editor: Editor
  const observedAtCommit: VectorSnapshot[][] = []
  const undo = new UndoManager({
    onChange: () => observedAtCommit.push(vectorSnapshots(editor))
  })
  editor = createEditor({ undo })
  try {
    editor.penAddVertex(20, 30)
    editor.penAddVertex(100, 30)
    editor.penAddVertex(100, 90)
    editor.penSetPendingClose(true)
    expect(observedAtCommit).toEqual([])
    editor.penCommit(true)

    const [finished] = vectorSnapshots(editor)
    expect(finished).toBeDefined()
    expect(finished.vectorNetwork).toMatchObject({
      vertices: [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 60 }]
    })
    expect(finished.vectorNetwork?.segments).toHaveLength(3)
    expect(finished.vectorNetwork?.regions).toHaveLength(1)
    expect(finished.fills).toEqual([])
    expect(finished.strokes).toHaveLength(1)
    expect(observedAtCommit).toEqual([[finished]])

    editor.undoAction()
    expect(editor.graph.getNode(finished.id)).toBeUndefined()
    expect(undo.canUndo).toBe(false)
    editor.redoAction()
    expect(vectorSnapshots(editor)).toEqual([finished])
    expect(undo.canRedo).toBe(false)
  } finally {
    editor.dispose()
  }
})

test('pen redo restores the finished geometry and paints with default history', () => {
  const editor = createEditor()
  try {
    editor.penAddVertex(20, 30)
    editor.penAddVertex(100, 30)
    editor.penAddVertex(100, 90)
    editor.penSetPendingClose(true)
    editor.penCommit(true)
    const [finished] = vectorSnapshots(editor)
    editor.undoAction()
    expect(editor.graph.getNode(finished.id)).toBeUndefined()
    editor.redoAction()
    expect(vectorSnapshots(editor)).toEqual([finished])
    expect(editor.undo.canRedo).toBe(false)
  } finally {
    editor.dispose()
  }
})
