import type { CanvasKit } from 'canvaskit-wasm'
import type { Cell } from '#input/runtime'
import { animationFrameTargetOf, type AnimationFrameTarget } from '#input/surface/owner-realm'

type ResizeObserverOptions = {
  canvasRef: Cell<HTMLCanvasElement | null>
  getCanvasKitValue: () => CanvasKit | null
  resizeCanvas: (canvas: HTMLCanvasElement) => void
}

export function observeCanvasResize({
  canvasRef,
  getCanvasKitValue,
  resizeCanvas
}: ResizeObserverOptions) {
  let resizeRaf = 0
  let rafTarget: AnimationFrameTarget | null = null

  const Observer =
    (
      canvasRef.value?.ownerDocument?.defaultView as
        | (Window & { ResizeObserver?: typeof ResizeObserver })
        | undefined
    )?.ResizeObserver ?? ResizeObserver

  const observer = new Observer(() => {
    const canvas = canvasRef.value
    if (!canvas || !getCanvasKitValue() || resizeRaf) return
    const target = animationFrameTargetOf(canvas)
    rafTarget = target
    resizeRaf = target.requestAnimationFrame(() => {
      resizeRaf = 0
      rafTarget = null
      resizeCanvas(canvas)
    })
  })

  if (canvasRef.value) observer.observe(canvasRef.value)
  return () => {
    observer.disconnect()
    if (resizeRaf) rafTarget?.cancelAnimationFrame(resizeRaf)
    resizeRaf = 0
    rafTarget = null
  }
}
