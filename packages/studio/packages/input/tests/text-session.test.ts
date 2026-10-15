import { afterEach, expect, test, vi } from 'vitest'
import { createEditor } from '@exec-studio/core/editor'
import { cell } from '../src/runtime'
import { createTextCompositionHandlers } from '../src/text-edit/editing'
import { createTextEditingSession } from '../src/text-edit/textarea'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('IME updates replace the composition and suppress a duplicate committed input', () => {
  const editor = createEditor()
  try {
    const node = editor.graph.createNode('TEXT', editor.state.currentPageId, {
      text: ''
    })
    const textarea = { value: '' } as HTMLTextAreaElement
    const insertText = vi.fn()
    const replaceComposedText = vi.fn()
    const finishComposition = vi.fn()
    const handlers = createTextCompositionHandlers({
      textareaRef: cell(textarea),
      getEditingNode: () => node,
      insertText,
      replaceComposedText,
      restoreComposition: vi.fn(),
      finishComposition,
      resetBlink: vi.fn()
    })
    handlers.onCompositionStart()
    handlers.onCompositionUpdate({ data: 'に' } as CompositionEvent)
    handlers.onCompositionUpdate({ data: '日本' } as CompositionEvent)
    expect(replaceComposedText.mock.calls.map((call) => call[0])).toEqual(['に', '日本'])
    textarea.value = '日本'
    handlers.onCompositionEnd({ data: '日本' } as CompositionEvent)
    expect(finishComposition).toHaveBeenCalledOnce()
    handlers.onInput({ data: '日本' } as InputEvent)
    expect(insertText).not.toHaveBeenCalled()
    handlers.onInput({ data: '!' } as InputEvent)
    expect(insertText).toHaveBeenCalledWith('!', node)
  } finally {
    editor.dispose()
  }
})

test('text sessions dispose textarea listeners and caret ownership on document exit', () => {
  const editor = createEditor()
  const removed = vi.fn()
  const textarea = Object.assign(new EventTarget(), {
    setAttribute: vi.fn(),
    focus: vi.fn(),
    remove: removed,
    tabIndex: 0,
    className: ''
  })
  vi.stubGlobal('document', {
    createElement: () => textarea,
    body: { appendChild: vi.fn() }
  })
  const textareaRef = cell<HTMLTextAreaElement | null>(null)
  const stopBlink = vi.fn()
  const disposeListeners = vi.fn()
  const resetComposition = vi.fn()
  const dispose = createTextEditingSession({
    store: editor,
    textareaRef,
    resetBlink: vi.fn(),
    stopBlink,
    resetComposition,
    bindTextArea: () => disposeListeners
  })
  try {
    const node = editor.graph.createNode('TEXT', editor.state.currentPageId)
    editor.startTextEditing(node.id)
    expect(textareaRef.value).toBe(textarea)
    editor.commitTextEdit()
    editor.requestRender()
    expect(textareaRef.value).toBe(null)
    expect(disposeListeners).toHaveBeenCalledOnce()
    expect(removed).toHaveBeenCalledOnce()
    expect(stopBlink).toHaveBeenCalled()
    dispose()
    editor.requestRender()
    expect(removed).toHaveBeenCalledOnce()
  } finally {
    dispose()
    editor.dispose()
  }
})

test('settlement finalizes the latest pending IME draft and suppresses its delayed input', () => {
  const editor = createEditor()
  try {
    const node = editor.graph.createNode('TEXT', editor.state.currentPageId)
    const textarea = { value: '' } as HTMLTextAreaElement
    const insertText = vi.fn()
    const replaceComposedText = vi.fn()
    const finishComposition = vi.fn()
    const handlers = createTextCompositionHandlers({
      textareaRef: cell(textarea),
      getEditingNode: () => node,
      insertText,
      replaceComposedText,
      restoreComposition: vi.fn(),
      finishComposition,
      resetBlink: vi.fn()
    })
    handlers.onCompositionStart()
    handlers.onCompositionUpdate({ data: 'に' } as CompositionEvent)
    textarea.value = '日本'
    handlers.settleDraft()
    expect(replaceComposedText.mock.calls.map((call) => call[0])).toEqual(['に', '日本'])
    expect(handlers.isComposing()).toBe(false)
    expect(finishComposition).toHaveBeenCalledOnce()
    handlers.onInput({ data: '日本' } as InputEvent)
    expect(insertText).not.toHaveBeenCalled()
    expect(textarea.value).toBe('')
  } finally {
    editor.dispose()
  }
})

test('settlement consumes pending ordinary input once and restores an empty canceled composition', () => {
  const editor = createEditor()
  try {
    const node = editor.graph.createNode('TEXT', editor.state.currentPageId)
    const textarea = { value: '!' } as HTMLTextAreaElement
    const insertText = vi.fn()
    const restoreComposition = vi.fn()
    const handlers = createTextCompositionHandlers({
      textareaRef: cell(textarea),
      getEditingNode: () => node,
      insertText,
      replaceComposedText: vi.fn(),
      restoreComposition,
      finishComposition: vi.fn(),
      resetBlink: vi.fn()
    })
    handlers.settleDraft()
    handlers.settleDraft()
    expect(insertText).toHaveBeenCalledExactlyOnceWith('!', node)
    expect(textarea.value).toBe('')
    handlers.onCompositionStart()
    handlers.settleDraft()
    expect(restoreComposition).toHaveBeenCalledExactlyOnceWith(node)
    expect(handlers.isComposing()).toBe(false)
  } finally {
    editor.dispose()
  }
})
