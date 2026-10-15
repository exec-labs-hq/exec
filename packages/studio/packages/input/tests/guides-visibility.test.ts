import { afterEach, expect, test } from 'vitest'
import { createDomHarness } from './dom-harness'
import type { CanvasInputHooks } from '../src/types'

let harness: ReturnType<typeof createDomHarness> | null = null
afterEach(() => {
  harness?.dispose()
  harness = null
})

test('visible default rulers create a document guide through pointer events', () => {
  harness = createDomHarness()
  const { editor, dispatch } = harness
  dispatch('mousedown', 100, 5)
  dispatch('mousemove', 100, 80)
  dispatch('mouseup', 100, 80)
  expect(editor.graph.getNode(editor.state.currentPageId)!.guides).toEqual([
    expect.objectContaining({ axis: 'y', position: 80 })
  ])
})

test('ruler visibility changes take effect without reattaching input', () => {
  let visible = false
  harness = createDomHarness({
    getShowRulers: () => visible
  } as CanvasInputHooks)
  const { editor, dispatch, input } = harness
  dispatch('mousemove', 100, 5)
  expect(input.state.cursorOverride).not.toBe('ns-resize')
  dispatch('mousedown', 100, 5)
  dispatch('mousemove', 100, 80)
  dispatch('mouseup', 100, 80)
  expect(editor.graph.getNode(editor.state.currentPageId)!.guides).toEqual([])
  visible = true
  dispatch('mousedown', 100, 5)
  dispatch('mousemove', 100, 90)
  dispatch('mouseup', 100, 90)
  expect(editor.graph.getNode(editor.state.currentPageId)!.guides).toEqual([
    expect.objectContaining({ axis: 'y', position: 90 })
  ])
})

test('a hidden ruler neither blocks edge guides nor deletes a guide dropped there', () => {
  let visible = false
  harness = createDomHarness({
    getShowRulers: () => visible
  } as CanvasInputHooks)
  const { editor, dispatch } = harness
  const page = editor.graph.getNode(editor.state.currentPageId)!
  const id = editor.addGuide(page.id, 'y', 40)!
  dispatch('mousedown', 100, 40)
  dispatch('mousemove', 100, 5)
  dispatch('mouseup', 100, 5)
  expect(page.guides).toEqual([expect.objectContaining({ id, position: 5 })])
  dispatch('mousedown', 100, 5)
  dispatch('mousemove', 100, 60)
  dispatch('mouseup', 100, 60)
  expect(page.guides).toEqual([expect.objectContaining({ id, position: 60 })])
  visible = true
  dispatch('mousedown', 100, 60)
  dispatch('mousemove', 100, 5)
  dispatch('mouseup', 100, 5)
  expect(page.guides).toEqual([])
})
