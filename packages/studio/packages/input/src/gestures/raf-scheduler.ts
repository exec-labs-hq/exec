import { animationFrameTargetOf, type AnimationFrameTarget } from '#input/surface/owner-realm'

export function createRafScheduler(
  flush: () => void,
  getCanvas?: () => HTMLCanvasElement | null | undefined
) {
  let rafId = 0
  let rafTarget: AnimationFrameTarget | null = null

  function schedule() {
    if (rafId) return
    const target = animationFrameTargetOf(getCanvas?.())
    rafTarget = target
    rafId = target.requestAnimationFrame(() => {
      rafId = 0
      rafTarget = null
      flush()
    })
  }

  function cancel() {
    if (!rafId) return
    rafTarget?.cancelAnimationFrame(rafId)
    rafId = 0
    rafTarget = null
  }

  return { schedule, cancel }
}
