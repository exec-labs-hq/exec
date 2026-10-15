import { afterEach, expect, test } from 'vitest'
import { createDomHarness } from './dom-harness'

let harness: ReturnType<typeof createDomHarness> | null = null
afterEach(() => {
  harness?.dispose()
  harness = null
})

function settle() {
  harness!.input.settleInteractions()
}

test('settlement cancels a move and releases capture without detaching the canvas', () => {
  harness = createDomHarness()
  const { editor, dispatch, target } = harness
  const box = editor.graph.createNode('RECTANGLE', editor.state.currentPageId, {
    x: 100,
    y: 100,
    width: 80,
    height: 80
  })
  dispatch('pointerdown', 120, 120)
  dispatch('mousedown', 120, 120)
  dispatch('mousemove', 150, 160)
  expect([box.x, box.y]).toEqual([130, 140])
  settle()
  expect([box.x, box.y]).toEqual([100, 100])
  expect(target.captures.size).toBe(0)
  expect(editor.state.transforming).toBe(false)
  settle()
  dispatch('mousedown', 120, 120)
  dispatch('mousemove', 140, 140)
  dispatch('mouseup', 140, 140)
  expect([box.x, box.y]).toEqual([120, 120])
  editor.undoAction()
  expect([box.x, box.y]).toEqual([100, 100])
})

test('canceling a provisional drawing preserves prior redo and never resurrects the canceled node', () => {
  harness = createDomHarness()
  const { editor, dispatch } = harness
  const box = editor.graph.createNode('RECTANGLE', editor.state.currentPageId, {
    name: 'Original'
  })
  editor.updateNodeWithUndo(box.id, { name: 'Renamed' }, 'Rename layer')
  editor.undoAction()
  expect(editor.undo.canRedo).toBe(true)
  editor.setTool('RECTANGLE')
  dispatch('mousedown', 300, 300)
  dispatch('mousemove', 400, 400)
  const canceled = editor.graph
    .getChildren(editor.state.currentPageId)
    .find((node) => node.id !== box.id)!
  settle()
  expect(editor.graph.getNode(canceled.id)).toBeUndefined()
  expect(editor.undo.isBatching).toBe(false)
  expect(editor.undo.canRedo).toBe(true)
  editor.redoAction()
  expect(box.name).toBe('Renamed')
  dispatch('mousedown', 500, 300)
  dispatch('mousemove', 600, 400)
  dispatch('mouseup', 600, 400)
  expect(editor.graph.getChildren(editor.state.currentPageId)).toHaveLength(2)
  editor.undoAction()
  expect(editor.graph.getChildren(editor.state.currentPageId).map((node) => node.id)).toEqual([
    box.id
  ])
  expect(editor.graph.getNode(canceled.id)).toBeUndefined()
})

test('settlement closes a draw batch before recording a pending nudge', () => {
  harness = createDomHarness()
  const { editor, dispatch } = harness
  const box = editor.graph.createNode('RECTANGLE', editor.state.currentPageId, {
    x: 100,
    y: 100
  })
  editor.select([box.id])
  editor.nudgeSelected(3, 0)
  editor.setTool('RECTANGLE')
  dispatch('mousedown', 300, 300)
  dispatch('mousemove', 400, 400)
  settle()
  expect(editor.graph.getChildren(editor.state.currentPageId).map((node) => node.id)).toEqual([
    box.id
  ])
  expect(box.x).toBe(103)
  expect(editor.undo.peekUndo()?.label).toBe('Nudge')
  expect(editor.undo.isBatching).toBe(false)
  editor.undoAction()
  expect(box.x).toBe(100)
  editor.redoAction()
  expect(box.x).toBe(103)
})

test('settlement cancels unfinished pen vertices without creating history', () => {
  harness = createDomHarness()
  const { editor } = harness
  editor.setTool('PEN')
  editor.penAddVertex(100, 100)
  editor.penAddVertex(200, 100)
  expect(editor.state.penState).not.toBeNull()
  settle()
  expect(editor.state.penState).toBeNull()
  expect(editor.graph.getChildren(editor.state.currentPageId)).toEqual([])
  expect(editor.undo.canUndo).toBe(false)
})
