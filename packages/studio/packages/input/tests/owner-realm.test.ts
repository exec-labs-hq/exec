import { afterEach, expect, test, vi } from 'vitest'
import { createEditor } from '@exec-studio/core/editor'
import { cell } from '../src/runtime'
import { documentOf, windowOf } from '../src/surface/owner-realm'
import { createTextEditingSession } from '../src/text-edit/textarea'
import { createDomHarness } from './dom-harness'

let harness: ReturnType<typeof createDomHarness> | null = null
afterEach(() => {
  harness?.dispose()
  harness = null
  vi.unstubAllGlobals()
})

function guideSelected(editor: ReturnType<typeof createDomHarness>['editor']) {
  const page = editor.graph.getNode(editor.state.currentPageId)!
  const id = editor.addGuide(page.id, 'y', 100)!
  editor.setSelectedGuide({ ownerId: page.id, guideId: id })
  return { page, id }
}

test('a canvas without an owner realm uses the page globals', () => {
  const page = new EventTarget()
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', { defaultView: page })
  expect(windowOf(null)).toBe(page)
  expect(windowOf({} as HTMLCanvasElement)).toBe(page)
  expect(documentOf(undefined)).toBe(document)
})

test('a canvas in a child realm reports that realm, not the page', () => {
  const child = { defaultView: new EventTarget() }
  const canvas = { ownerDocument: child } as unknown as HTMLCanvasElement
  expect(windowOf(canvas)).toBe(child.defaultView)
  expect(documentOf(canvas)).toBe(child)
})

test('shortcuts follow the realm that displays the canvas', () => {
  const child = { defaultView: new EventTarget() }
  harness = createDomHarness({}, child)
  const { page, id } = guideSelected(harness.editor)
  // Key events in the page cannot reach a canvas that lives in another realm.
  harness.dispatch('keydown', 0, 0, { code: 'Delete' }, harness.windowTarget)
  expect(page.guides.map((guide) => guide.id)).toEqual([id])
  harness.dispatch('keydown', 0, 0, { code: 'Delete' }, child.defaultView)
  expect(page.guides).toEqual([])
})

test('child realm listeners are removed when input detaches', () => {
  const child = { defaultView: new EventTarget() }
  const remove = vi.spyOn(child.defaultView, 'removeEventListener')
  harness = createDomHarness({}, child)
  harness.input.detach()
  expect(remove).toHaveBeenCalledWith('keydown', expect.any(Function), undefined)
  const { page, id } = guideSelected(harness.editor)
  harness.dispatch('keydown', 0, 0, { code: 'Delete' }, child.defaultView)
  expect(page.guides.map((guide) => guide.id)).toEqual([id])
})

test('the hidden text area is created in the document that displays the canvas', () => {
  const editor = createEditor()
  const make = (name: string) =>
    Object.assign(new EventTarget(), {
      name, setAttribute: vi.fn(), focus: vi.fn(), remove: vi.fn(), tabIndex: 0, className: ''
    })
  const pageArea = make('page')
  const childArea = make('child')
  vi.stubGlobal('document', { createElement: () => pageArea, body: { appendChild: vi.fn() } })
  const childBody = { appendChild: vi.fn() }
  const childDocument = { createElement: () => childArea, body: childBody } as unknown as Document
  const textareaRef = cell<HTMLTextAreaElement | null>(null)
  const dispose = createTextEditingSession({
    store: editor, textareaRef, resetBlink: vi.fn(), stopBlink: vi.fn(), resetComposition: vi.fn(),
    bindTextArea: () => () => {}, ownerDocument: () => childDocument
  })
  try {
    editor.startTextEditing(editor.graph.createNode('TEXT', editor.state.currentPageId).id)
    expect(textareaRef.value).toBe(childArea)
    expect(childBody.appendChild).toHaveBeenCalledWith(childArea)
    expect(childArea.focus).toHaveBeenCalled()
  } finally {
    dispose()
    editor.dispose()
  }
})
