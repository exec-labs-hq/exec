import type { CanvasKit } from 'canvaskit-wasm'
import type { Cell } from '#input/runtime'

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

  const observer = new ResizeObserver(() => {
    const canvas = canvasRef.value
    if (!canvas || !getCanvasKitValue() || resizeRaf) return
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0
      resizeCanvas(canvas)
    })
  })

  if (canvasRef.value) observer.observe(canvasRef.value)
  return () => {
    observer.disconnect()
    if (resizeRaf) cancelAnimationFrame(resizeRaf)
    resizeRaf = 0
  }
}
