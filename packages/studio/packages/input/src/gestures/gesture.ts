import type { Cell, ListenerScope } from '#input/runtime'

import type { Editor } from '@exec-studio/core/editor'

import { createRafScheduler } from '#input/gestures/raf-scheduler'

export function setupSafariGestureZoom(canvasRef: Cell<HTMLCanvasElement | null>, editor: Editor, scope: ListenerScope) {
  let gestureStartZoom = 1
  let pendingGesture: { scale: number; sx: number; sy: number } | null = null

  function flushGesture() {
    if (!pendingGesture) return
    editor.setHoveredNode(null)
    const { scale, sx, sy } = pendingGesture
    pendingGesture = null
    editor.setZoomAroundPoint(gestureStartZoom * scale, sx, sy)
  }

  const gestureScheduler = createRafScheduler(flushGesture, () => canvasRef.value)
  scope.add(gestureScheduler.cancel)

  scope.listen(
    canvasRef.value,
    'gesturestart' as keyof HTMLElementEventMap,
    (e: Event) => {
      e.preventDefault()
      gestureStartZoom = editor.state.zoom
    },
    { passive: false }
  )
  scope.listen(
    canvasRef.value,
    'gesturechange' as keyof HTMLElementEventMap,
    (e: Event) => {
      e.preventDefault()
      const ge = e as GestureEvent
      const canvas = canvasRef.value
      if (!canvas) return
      const rect = canvas.getBoundingClientRect()
      pendingGesture = {
        scale: ge.scale,
        sx: ge.clientX - rect.left,
        sy: ge.clientY - rect.top
      }
      gestureScheduler.schedule()
    },
    { passive: false }
  )
  scope.listen(
    canvasRef.value,
    'gestureend' as keyof HTMLElementEventMap,
    (e: Event) => {
      e.preventDefault()
    },
    { passive: false }
  )
}
