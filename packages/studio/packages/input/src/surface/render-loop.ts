import type { Editor, EditorState } from '@exec-studio/core/editor'

import { animationFrameTargetOf, type AnimationFrameTarget } from './owner-realm'
import type { CanvasRenderLayer } from './types'

type RenderLoopOptions = {
  layer?: CanvasRenderLayer
  getRenderState?: () => EditorState
  shouldSuspendRender?: () => boolean
  getWindow?: () => AnimationFrameTarget | null | undefined
}

type EditorRenderScheduler = {
  schedule: (callback: () => void) => void
  cancel: (callback: () => void) => void
}

const renderSchedulers = new WeakMap<Editor, WeakMap<object, EditorRenderScheduler>>()

function getRenderScheduler(editor: Editor, host: AnimationFrameTarget): EditorRenderScheduler {
  let byHost = renderSchedulers.get(editor)
  if (!byHost) {
    byHost = new WeakMap()
    renderSchedulers.set(editor, byHost)
  }
  const existing = byHost.get(host)
  if (existing) return existing

  let frameId: number | null = null
  const callbacks = new Set<() => void>()

  function flush() {
    frameId = null
    const pending = [...callbacks]
    callbacks.clear()
    for (const callback of pending) callback()
  }

  const scheduler: EditorRenderScheduler = {
    schedule(callback: () => void) {
      callbacks.add(callback)
      if (frameId !== null) return
      frameId = host.requestAnimationFrame(flush)
    },
    cancel(callback: () => void) {
      callbacks.delete(callback)
      if (callbacks.size === 0 && frameId !== null) {
        host.cancelAnimationFrame(frameId)
        frameId = null
      }
    }
  }

  byHost.set(host, scheduler)
  return scheduler
}

function shouldScheduleForSelection(layer: CanvasRenderLayer | undefined) {
  return layer !== 'scene'
}

export function createCanvasRenderLoop(
  editor: Editor,
  renderNow: () => void,
  options: RenderLoopOptions = {}
) {
  const getRenderState = options.getRenderState ?? (() => editor.state)
  let activeScheduler: EditorRenderScheduler | null = null
  let dirty = true
  let frameScheduled = false
  let lastRenderVersion = -1
  let lastCanvasVersion = -1
  let lastSelectedIds: Set<string> | null = null

  function renderFrame() {
    frameScheduled = false
    activeScheduler = null
    if (options.shouldSuspendRender?.() === true) {
      dirty = true
      return
    }
    const state = getRenderState()

    const versionChanged = state.renderVersion !== lastRenderVersion
    const sceneChanged = state.canvasVersion !== lastCanvasVersion
    const selectionChanged = state.selectedIds !== lastSelectedIds
    if (dirty || versionChanged || sceneChanged || selectionChanged) {
      dirty = false
      renderNow()
    }
  }

  const scheduleFrame = () => {
    if (options.shouldSuspendRender?.() === true) {
      dirty = true
      return
    }
    if (frameScheduled) return
    const host = options.getWindow?.() ?? animationFrameTargetOf(null)
    const scheduler = getRenderScheduler(editor, host)
    frameScheduled = true
    activeScheduler = scheduler
    scheduler.schedule(renderFrame)
  }

  const scheduleDirtyFrame = () => {
    dirty = true
    scheduleFrame()
  }

  const unsubscribe = [
    editor.onEditorEvent('render:requested', scheduleDirtyFrame),
    editor.onEditorEvent('viewport:changed', scheduleFrame),
    editor.onEditorEvent('repaint:requested', scheduleDirtyFrame)
  ]

  if (shouldScheduleForSelection(options.layer)) {
    unsubscribe.push(editor.onEditorEvent('selection:changed', scheduleFrame))
  }

  function markRendered() {
    const state = getRenderState()
    lastRenderVersion = state.renderVersion
    lastCanvasVersion = state.canvasVersion
    lastSelectedIds = state.selectedIds
  }

  function cancelFrame() {
    if (!frameScheduled) return
    activeScheduler?.cancel(renderFrame)
    activeScheduler = null
    frameScheduled = false
    dirty = true
  }

  function pause() {
    for (const off of unsubscribe) off()
    cancelFrame()
  }

  return {
    pause,
    cancelFrame,
    markRendered,
    markDirty() {
      dirty = true
      scheduleFrame()
    }
  }
}
