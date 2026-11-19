import { vi } from 'vitest'
import { createEditor } from '@exec-studio/core/editor'
import { createCanvasInput } from '../src/controller'
import type { CanvasInputHooks } from '../src/types'

class CanvasTarget extends EventTarget {
  clientWidth = 1200
  clientHeight = 800
  captures = new Set<number>()
  /** A canvas hosted in another realm reports that realm's document, as a real element does. */
  ownerDocument?: { defaultView: EventTarget }
  focus() {}
  getBoundingClientRect() { return {left: 0, top: 0, width: 1200, height: 800} }
  setPointerCapture(id: number) { this.captures.add(id) }
  hasPointerCapture(id: number) { return this.captures.has(id) }
  releasePointerCapture(id: number) { this.captures.delete(id) }
}

export function createDomHarness(hooks: CanvasInputHooks = {}, owner?: { defaultView: EventTarget }) {
  const windowTarget = new EventTarget()
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  vi.stubGlobal('window', Object.assign(windowTarget, {devicePixelRatio: 1}))
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback)
    return frameId
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const target = new CanvasTarget()
  target.ownerDocument = owner
  const canvas = target as unknown as HTMLCanvasElement
  const editor = createEditor()
  const input = createCanvasInput(editor, hooks)
  input.attach(canvas)
  function dispatch(type: string, x = 0, y = 0, extra: Record<string, unknown> = {}, at: EventTarget = target) {
    const event = Object.assign(new Event(type, {cancelable: true}), {
      clientX: x, clientY: y, screenX: x, screenY: y,
      button: 0, buttons: 1, shiftKey: false, ctrlKey: false,
      metaKey: false, altKey: false, pointerType: 'mouse', pointerId: 1, ...extra
    })
    at.dispatchEvent(event)
    return event
  }
  return {
    editor, input, canvas, target, frames, dispatch, windowTarget,
    flushFrames() {
      const pending = [...frames.values()]
      frames.clear()
      for (const callback of pending) callback(performance.now())
    },
    dispose() { input.detach(); editor.dispose(); vi.unstubAllGlobals() }
  }
}
