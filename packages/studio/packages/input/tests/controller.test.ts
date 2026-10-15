import { afterEach, describe, expect, test } from 'vitest'
import { createDomHarness } from './dom-harness'

let harness: ReturnType<typeof createDomHarness> | null = null
afterEach(() => { harness?.dispose(); harness = null })

describe('canvas controller', () => {
  test('selects and commits a drag through DOM events with one undo step', () => {
    harness = createDomHarness()
    const {editor, dispatch} = harness
    const box = editor.graph.createNode('RECTANGLE', editor.state.currentPageId, {
      x: 100, y: 100, width: 80, height: 80
    })
    dispatch('mousedown', 120, 120)
    expect([...editor.state.selectedIds]).toEqual([box.id])
    dispatch('mousemove', 150, 160)
    dispatch('mouseup', 150, 160)
    expect([box.x, box.y]).toEqual([130, 140])
    editor.undoAction()
    expect([box.x, box.y]).toEqual([100, 100])
  })

  test('draws a rectangle and restores the selection tool', () => {
    harness = createDomHarness()
    const {editor, dispatch} = harness
    editor.setTool('RECTANGLE')
    dispatch('mousedown', 80, 80)
    dispatch('mousemove', 180, 130)
    dispatch('mouseup', 180, 130)
    const [box] = editor.graph.getChildren(editor.state.currentPageId)
    expect([box.type, box.x, box.y, box.width, box.height]).toEqual(['RECTANGLE', 80, 80, 100, 50])
    expect(editor.state.activeTool).toBe('SELECT')
    editor.undoAction()
    expect(editor.graph.getChildren(editor.state.currentPageId)).toEqual([])
  })

  test('shows the open hand, the closed hand while a pan drags, then the open hand again', () => {
    harness = createDomHarness()
    const {editor, input, dispatch} = harness
    const seen: string[] = []
    editor.setTool('HAND')
    input.onCursorChange(cursor => seen.push(cursor))
    dispatch('mousedown', 100, 100)
    dispatch('mousemove', 140, 120)
    dispatch('mouseup', 140, 120)
    expect(seen).toEqual(['grab', 'grabbing', 'grab'])
  })

  test('reports document coordinates and unsubscribes context menus', () => {
    harness = createDomHarness()
    const {editor, input, dispatch} = harness
    editor.pan(40, 20)
    editor.setZoomAroundPoint(2, 0, 0)
    const points: unknown[] = []
    const off = input.onContextMenu(event => points.push([event.screenPoint, event.documentPoint]))
    dispatch('contextmenu', 100, 100)
    expect(points).toEqual([[{x: 100, y: 100}, editor.screenToCanvas(100, 100)]])
    off()
    dispatch('contextmenu', 100, 100)
    expect(points).toHaveLength(1)
  })

  test('coalesces wheel input and cancels the pending frame when detached', () => {
    harness = createDomHarness()
    const {editor, input, dispatch, frames, flushFrames} = harness
    const initial = editor.state.panX
    dispatch('wheel', 100, 100, {deltaX: 5, deltaY: 10, deltaMode: 0})
    dispatch('wheel', 100, 100, {deltaX: 7, deltaY: 3, deltaMode: 0})
    expect(frames.size).toBe(1)
    flushFrames()
    expect(editor.state.panX).toBe(initial - 12)
    dispatch('wheel', 100, 100, {deltaX: 5, deltaY: 10, deltaMode: 0})
    input.detach()
    expect(frames.size).toBe(0)
    expect(editor.state.navigation.phase).toBe('idle')
  })

  test('detaches listeners and releases mouse pointer capture', () => {
    harness = createDomHarness()
    const {input, editor, dispatch, target} = harness
    dispatch('pointerdown', 100, 100)
    expect(target.captures.size).toBe(1)
    input.detach()
    expect(target.captures.size).toBe(0)
    editor.setTool('RECTANGLE')
    dispatch('mousedown', 80, 80)
    expect(editor.graph.getChildren(editor.state.currentPageId)).toEqual([])
  })

  test('cancels move previews when detached instead of retaining uncommitted positions', () => {
    harness = createDomHarness()
    const {input, editor, dispatch} = harness
    const box = editor.graph.createNode('RECTANGLE', editor.state.currentPageId, {
      x: 100, y: 100, width: 80, height: 80
    })
    dispatch('mousedown', 120, 120)
    dispatch('mousemove', 150, 160)
    expect([box.x, box.y]).toEqual([130, 140])
    input.detach()
    expect([box.x, box.y]).toEqual([100, 100])
    expect(editor.state.transforming).toBe(false)
  })

  test('cancels resize geometry and hidden draw previews when detached', () => {
    harness = createDomHarness()
    const {input, editor, dispatch} = harness
    const box = editor.graph.createNode('RECTANGLE', editor.state.currentPageId, {
      x: 100, y: 100, width: 80, height: 80
    })
    editor.select([box.id])
    dispatch('mousedown', 180, 180)
    dispatch('mousemove', 220, 230)
    expect([box.width, box.height]).toEqual([120, 130])
    input.detach()
    expect([box.width, box.height]).toEqual([80, 80])
    input.attach(harness.canvas)
    editor.setTool('FRAME')
    dispatch('mousedown', 300, 300)
    dispatch('mousemove', 400, 400)
    expect(editor.graph.getChildren(editor.state.currentPageId)).toHaveLength(2)
    input.detach()
    expect(editor.graph.getChildren(editor.state.currentPageId)).toHaveLength(1)
  })
})
