import { afterEach, expect, test, vi } from 'vitest'
import type { CanvasKit } from 'canvaskit-wasm'
import type { SkiaRenderer } from '@exec-studio/core/canvas'
import { createDomHarness } from './dom-harness'

let harness: ReturnType<typeof createDomHarness> | null = null
afterEach(() => {
  harness?.dispose()
  harness = null
  vi.useRealTimers()
})

function setup(isEnabled: () => boolean = () => true) {
  vi.useFakeTimers()
  let resolve!: (text: string) => void
  const read = new Promise<string>((complete) => {
    resolve = complete
  })
  harness = createDomHarness({ isEnabled })
  const { editor } = harness
  const textareas: EventTarget[] = []
  vi.stubGlobal('navigator', { clipboard: { readText: () => read } })
  vi.stubGlobal('document', {
    createElement() {
      const textarea = Object.assign(new EventTarget(), {
        value: '',
        setAttribute() {},
        focus() {},
        remove() {}
      })
      textareas.push(textarea)
      return textarea
    },
    body: { appendChild() {} }
  })
  // The actual TextEditor handles insertion and graph/history changes. Its
  // supported headless state needs no paragraph or font/GPU rasterization.
  const renderer = {} as SkiaRenderer
  editor.setCanvasKit({} as CanvasKit, renderer)
  editor.removeCanvasRenderer(renderer)
  const node = editor.graph.createNode('TEXT', editor.state.currentPageId, { text: 'One' })
  editor.startTextEditing(node.id)
  function paste() {
    const event = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'KeyV',
      metaKey: true
    })
    textareas.at(-1)!.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  }
  async function complete() {
    resolve('!')
    await read
    await Promise.resolve()
  }
  return { editor, node, paste, complete }
}

test('late clipboard completion after detach neither changes text nor restarts caret timers', async () => {
  const { node, paste, complete } = setup()
  paste()
  harness!.input.detach()
  expect(vi.getTimerCount()).toBe(0)
  await complete()
  expect.soft(node.text).toBe('One')
  expect(vi.getTimerCount()).toBe(0)
})

test('late paste cannot modify another text session', async () => {
  const { editor, node, paste, complete } = setup()
  paste()
  const next = editor.graph.createNode('TEXT', editor.state.currentPageId, { text: 'Two' })
  editor.startTextEditing(next.id)
  await complete()
  expect(node.text).toBe('One')
  expect(next.text).toBe('Two')
  expect(editor.textEditor?.state?.text).toBe('Two')
})

test('late paste cannot enter a newly opened session for the same text node', async () => {
  const { editor, node, paste, complete } = setup()
  paste()
  editor.commitTextEdit()
  editor.startTextEditing(node.id)
  await complete()
  expect(node.text).toBe('One')
  expect(editor.textEditor?.state?.text).toBe('One')
})

test('a paused editor ignores a pending clipboard completion', async () => {
  let enabled = true
  const { node, paste, complete } = setup(() => enabled)
  paste()
  enabled = false
  await complete()
  expect(node.text).toBe('One')
})

test('an admitted paste still records text once through normal editor history', async () => {
  const { editor, node, paste, complete } = setup()
  paste()
  await complete()
  expect(node.text).toBe('One!')
  editor.commitTextEdit()
  editor.undoAction()
  expect(node.text).toBe('One')
  editor.redoAction()
  expect(node.text).toBe('One!')
})
