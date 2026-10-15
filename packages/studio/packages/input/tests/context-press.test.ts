import { afterEach, describe, expect, test } from 'vitest'

import { createDomHarness } from './dom-harness'

let harness: ReturnType<typeof createDomHarness>

afterEach(() => harness.dispose())

/** A secondary press: the right button, or Ctrl plus the primary button (macOS). */
const SECONDARY = [{ button: 2, buttons: 2 }, { button: 0, buttons: 1, ctrlKey: true }]

function setup() {
  harness = createDomHarness()
  const { editor } = harness
  const pageId = editor.state.currentPageId
  const back = editor.graph.createNode('FRAME', pageId, { name: 'Back', x: 0, y: 0, width: 200, height: 200 })
  const front = editor.graph.createNode('FRAME', pageId, { name: 'Front', x: 400, y: 0, width: 200, height: 200 })
  const screen = (x: number, y: number) => {
    const origin = editor.screenToCanvas(0, 0)
    const unit = editor.screenToCanvas(1, 1)
    return { x: (x - origin.x) / (unit.x - origin.x), y: (y - origin.y) / (unit.y - origin.y) }
  }
  return { editor, back, front, screen }
}

describe.each(SECONDARY)('secondary press %o', (press) => {
  test('selects the layer under the pointer without starting a drag', () => {
    const { editor, back, front, screen } = setup()
    const { dispatch } = harness
    editor.select([front.id])
    const at = screen(100, 100)
    dispatch('mousedown', at.x, at.y, press)
    expect([...editor.state.selectedIds]).toEqual([back.id])
    dispatch('mousemove', at.x + 80, at.y + 40, { buttons: press.buttons })
    dispatch('mouseup', at.x + 80, at.y + 40)
    expect(editor.graph.getNode(back.id)).toMatchObject({ x: 0, y: 0 })
  })

  test('keeps a selection that already holds the layer', () => {
    const { editor, back, front, screen } = setup()
    editor.select([back.id, front.id])
    const at = screen(100, 100)
    harness.dispatch('mousedown', at.x, at.y, press)
    expect([...editor.state.selectedIds].sort()).toEqual([back.id, front.id].sort())
  })

  test('clears the selection on empty canvas instead of starting a marquee', () => {
    const { editor, back, screen } = setup()
    editor.select([back.id])
    const at = screen(1000, 700)
    harness.dispatch('mousedown', at.x, at.y, press)
    expect(editor.state.selectedIds.size).toBe(0)
    harness.dispatch('mousemove', at.x - 900, at.y - 600, { buttons: press.buttons })
    expect(editor.state.selectedIds.size).toBe(0)
  })
})
