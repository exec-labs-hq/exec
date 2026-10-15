import { afterEach, expect, test } from 'vitest'
import { createDomHarness } from './dom-harness'

let harness: ReturnType<typeof createDomHarness> | null = null
afterEach(() => {
  harness?.dispose()
  harness = null
})

function selectedGuide() {
  const { editor } = harness!
  const page = editor.graph.getNode(editor.state.currentPageId)!
  const id = editor.addGuide(page.id, 'y', 100)!
  editor.setSelectedGuide({ ownerId: page.id, guideId: id })
  return { page, id }
}

test.each(['Delete', 'Backspace'])('disabled input preserves a guide on %s', (code) => {
  harness = createDomHarness({ isEnabled: () => false })
  const { page, id } = selectedGuide()
  const event = harness.dispatch('keydown', 0, 0, { code }, harness.windowTarget)
  expect(page.guides.map((guide) => guide.id)).toEqual([id])
  expect(event.defaultPrevented).toBe(false)
})

test.each(['INPUT', 'TEXTAREA', 'SELECT', 'contenteditable'])(
  'guide shortcuts preserve edits inside %s',
  (kind) => {
    harness = createDomHarness()
    const { page, id } = selectedGuide()
    const target = {
      isContentEditable: kind === 'contenteditable',
      closest: (selector: string) =>
        kind !== 'contenteditable' && selector.includes(kind.toLowerCase()) ? target : null
    }
    const event = Object.assign(new Event('keydown', { cancelable: true }), { code: 'Backspace' })
    // The Node DOM harness owns dispatch; this retains the browser's focused
    // descendant target while exercising the actual global controller listener.
    Object.defineProperty(event, 'target', { value: target })
    harness.windowTarget.dispatchEvent(event)
    expect(page.guides.map((guide) => guide.id)).toEqual([id])
    expect(event.defaultPrevented).toBe(false)
  }
)

test('enabled canvas guide deletion still consumes its shortcut', () => {
  harness = createDomHarness()
  const { page } = selectedGuide()
  const event = harness.dispatch('keydown', 0, 0, { code: 'Delete' }, harness.windowTarget)
  expect(page.guides).toEqual([])
  expect(event.defaultPrevented).toBe(true)
})

test('disabled input does not select a layer on double click', () => {
  harness = createDomHarness({ isEnabled: () => false })
  const { editor, dispatch } = harness
  editor.graph.createNode('RECTANGLE', editor.state.currentPageId, {
    x: 100,
    y: 100,
    width: 80,
    height: 80
  })
  dispatch('dblclick', 120, 120)
  expect([...editor.state.selectedIds]).toEqual([])
})

test.each([false, true])('padding editing follows enabled=%s on double click', (enabled) => {
  harness = createDomHarness({ isEnabled: () => enabled })
  const { editor, dispatch, input } = harness
  const frame = editor.graph.createNode('FRAME', editor.state.currentPageId, {
    x: 100,
    y: 100,
    width: 200,
    height: 120,
    layoutMode: 'HORIZONTAL',
    paddingTop: 20
  })
  editor.select([frame.id])
  dispatch('dblclick', 200, 110)
  if (enabled)
    expect(input.state.autoLayoutPaddingEdit).toEqual({
      nodeId: frame.id,
      side: 'top',
      value: 20,
      previous: 20
    })
  else expect(input.state.autoLayoutPaddingEdit).toBeNull()
})
