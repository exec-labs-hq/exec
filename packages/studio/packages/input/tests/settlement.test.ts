import { afterEach, expect, test } from 'vitest'
import { sketchBindings } from '@exec-studio/core/sketch'
import { readPluginData } from '@exec-studio/scene-graph/plugin-data/field'
import { OPEN_PENCIL_PLUGIN_DATA } from '@exec-studio/scene-graph/plugin-data/fields'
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

test('settles a private Canvas stroke as one reversible edit with its full geometry', () => {
  harness = createDomHarness({ sketchStyle: () => ({ stroke: '#64748b' }) })
  const { editor, dispatch, target } = harness
  const drawing = () => editor.graph.getChildren(editor.state.currentPageId)
  editor.setTool('DRAW')
  dispatch('pointerdown', 100, 100)
  dispatch('mousedown', 100, 100)
  dispatch('mousemove', 130, 110)
  dispatch('mousemove', 170, 140)
  expect(drawing()).toEqual([])
  expect(editor.state.sketchPreview?.tool).toBe('DRAW')
  settle()
  expect(editor.state.sketchPreview).toBeNull()
  expect(target.captures.size).toBe(0)
  const network = structuredClone(drawing()[0].vectorNetwork)
  expect(network?.vertices).toEqual([{ x: 0, y: 0 }, { x: 30, y: 10 }, { x: 70, y: 40 }])
  editor.undoAction()
  expect(drawing()).toEqual([])
  expect(editor.undo.canUndo).toBe(false)
  editor.redoAction()
  expect(drawing()[0].vectorNetwork).toEqual(network)
})

test('cancels an Arrow gesture without creating content', () => {
  harness = createDomHarness({ sketchStyle: () => ({}) })
  const { editor, dispatch } = harness
  editor.setTool('ARROW')
  dispatch('mousedown', 100, 100)
  dispatch('mousemove', 230, 110)
  dispatch('pointercancel', 230, 110)
  expect(editor.state.sketchPreview).toBeNull()
  expect(editor.graph.getChildren(editor.state.currentPageId)).toEqual([])
  expect(editor.undo.canUndo).toBe(false)
})

test('read-only Canvas can pan with the hand tool without accepting drawing edits', () => {
  harness = createDomHarness({ sketchStyle: () => ({}), isEnabled: () => false, canNavigate: () => true })
  const { editor, dispatch } = harness
  const original = { x: editor.state.panX, y: editor.state.panY }
  editor.setTool('HAND')
  dispatch('mousedown', 100, 100)
  dispatch('mousemove', 140, 125)
  dispatch('mouseup', 140, 125)
  expect([editor.state.panX, editor.state.panY]).toEqual([original.x + 40, original.y + 25])
  editor.setTool('DRAW')
  dispatch('mousedown', 100, 100)
  dispatch('mousemove', 140, 125)
  dispatch('mouseup', 140, 125)
  expect(editor.graph.getChildren(editor.state.currentPageId)).toEqual([])
})

test('custom drawing controls leave the standard Frame and Pen input paths available', () => {
  harness = createDomHarness({ sketchStyle: () => ({ strokeWidth: 4 }) })
  const { editor, dispatch } = harness
  editor.setTool('FRAME')
  dispatch('mousedown', 160, 160)
  dispatch('mousemove', 330, 300)
  dispatch('mouseup', 330, 300)
  expect(editor.graph.getChildren(editor.state.currentPageId).map(node => node.type)).toEqual(['FRAME'])
  editor.setTool('PEN')
  dispatch('mousedown', 450, 400)
  dispatch('mouseup', 450, 400)
  expect(editor.state.penState).not.toBeNull()
})

test('draws an editable diamond and keeps the selected tool active when locked', () => {
  harness = createDomHarness({ getToolLocked: () => true })
  const { editor, dispatch } = harness
  editor.setTool('DIAMOND')
  dispatch('mousedown', 160, 160)
  dispatch('mousemove', 260, 230)
  dispatch('mouseup', 260, 230)
  expect(editor.graph.getChildren(editor.state.currentPageId)[0]).toMatchObject({
    type: 'POLYGON', name: 'Diamond', pointCount: 4
  })
  expect(editor.state.activeTool).toBe('DIAMOND')
})

test('eraser previews the top layer only and clears it as one undoable edit', () => {
  harness = createDomHarness()
  const { editor, dispatch } = harness
  const page = editor.state.currentPageId
  const design = editor.graph.createNode('RECTANGLE', page, { x: 100, y: 100, width: 140, height: 140 })
  editor.setTool('DRAW')
  dispatch('mousedown', 120, 120)
  dispatch('mousemove', 210, 160)
  dispatch('mouseup', 210, 160)
  const ink = editor.graph.getChildren(page).find(node => node.type === 'VECTOR')!
  editor.setTool('ERASER')
  dispatch('mousedown', 150, 134)
  expect(editor.state.sketchPreview?.eraseIds).toEqual(new Set([ink.id]))
  expect(editor.graph.getNode(ink.id)).toBeDefined()
  dispatch('mouseup', 150, 134)
  expect(editor.graph.getChildren(page).map(node => node.id)).toEqual([design.id])
  editor.undoAction()
  expect(editor.graph.getNode(ink.id)).toBeDefined()
})

test('laser drawing is ephemeral and never creates an undo entry', () => {
  harness = createDomHarness()
  const { editor, dispatch } = harness
  editor.setTool('LASER')
  dispatch('mousedown', 80, 80)
  dispatch('mousemove', 98, 103)
  expect(editor.state.sketchPreview?.tool).toBe('LASER')
  settle()
  expect(editor.state.sketchPreview).toBeNull()
  expect(editor.graph.getChildren(editor.state.currentPageId)).toEqual([])
  expect(editor.undo.canUndo).toBe(false)
})

test('a stylus stroke records pressure for each vertex and consumes compatibility mouse events', () => {
  harness = createDomHarness()
  const { editor, dispatch } = harness
  const pen = { pointerType: 'pen', pointerId: 2 }
  editor.setTool('DRAW')
  const down = dispatch('pointerdown', 100, 100, { ...pen, pressure: 0.18 })
  expect(down.defaultPrevented).toBe(true)
  dispatch('pointermove', 135, 112, { ...pen, pressure: 0.82 })
  dispatch('pointerup', 170, 130, { ...pen, pressure: 0 })
  const [stroke] = editor.graph.getChildren(editor.state.currentPageId)
  expect(stroke.vectorNetwork?.vertices).toHaveLength(3)
  expect(readPluginData(stroke.pluginData, OPEN_PENCIL_PLUGIN_DATA.drawingPressure)).toEqual([0.18, 0.82, 0.82])
  expect(stroke.strokeGeometry).toEqual([])
  editor.undoAction()
  expect(editor.graph.getChildren(editor.state.currentPageId)).toEqual([])
})

function drawArrow(from: [number, number], to: [number, number]) {
  const { editor, dispatch } = harness!
  editor.graph.createNode('RECTANGLE', editor.state.currentPageId, { x: 100, y: 100, width: 200, height: 120 })
  editor.setTool('ARROW')
  dispatch('mousedown', ...from)
  dispatch('mousemove', ...to)
  dispatch('mouseup', ...to)
  const arrow = editor.graph.getChildren(editor.state.currentPageId).find(node => node.type === 'LINE')!
  return { arrow, bindings: sketchBindings(arrow), rectangle: editor.graph.getChildren(editor.state.currentPageId)[0] }
}

test('an arrow drawn entirely inside one shape stays where it was drawn and unbound', () => {
  harness = createDomHarness({ sketchStyle: () => ({}) })
  const { arrow, bindings } = drawArrow([150, 150], [250, 150])
  expect(bindings).toEqual({ start: null, end: null })
  expect([arrow.x, arrow.y, arrow.width, arrow.rotation]).toEqual([150, 150, 100, 0])
})

test('an arrow that leaves its shape attaches to it and ends free in open space', () => {
  harness = createDomHarness({ sketchStyle: () => ({}) })
  const { bindings, rectangle } = drawArrow([150, 150], [400, 150])
  expect(bindings).toEqual({ start: rectangle.id, end: null })
})

test('a click inside a shape leaves the default arrow unbound when it would stay inside', () => {
  harness = createDomHarness({ sketchStyle: () => ({}) })
  const { arrow, bindings } = drawArrow([120, 150], [120, 150])
  expect(bindings).toEqual({ start: null, end: null })
  expect([arrow.x, arrow.width]).toEqual([120, 100])
})
