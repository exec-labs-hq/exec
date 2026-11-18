import { IS_BROWSER } from '@exec-studio/core/constants'

export type AnimationFrameTarget = Pick<
  typeof globalThis,
  'requestAnimationFrame' | 'cancelAnimationFrame'
>

/**
 * The window and document that actually display the canvas.
 *
 * Keyboard, blur, visibility, DPR and rAF belong to the realm the canvas lives in. That is the page
 * itself unless the canvas is hosted in a child or popout window, where global `window` and
 * `document` belong to the parent realm. Before the canvas is attached, or without a DOM, these
 * fall back to the globals.
 */
export function windowOf(canvas: HTMLCanvasElement | null | undefined): Window {
  return (
    canvas?.ownerDocument?.defaultView ??
    (typeof window !== 'undefined' ? window : (globalThis as unknown as Window))
  )
}

export function documentOf(canvas: HTMLCanvasElement | null | undefined): Document {
  return (
    canvas?.ownerDocument ??
    (typeof document !== 'undefined' ? document : (undefined as unknown as Document))
  )
}

export function devicePixelRatioOf(canvas: HTMLCanvasElement | null | undefined): number {
  const ownerView = canvas?.ownerDocument?.defaultView
  if (ownerView) return ownerView.devicePixelRatio || 1
  return IS_BROWSER ? window.devicePixelRatio || 1 : 1
}

export function animationFrameTargetOf(
  canvas: HTMLCanvasElement | null | undefined
): AnimationFrameTarget {
  const ownerView = canvas?.ownerDocument?.defaultView
  if (ownerView && typeof ownerView.requestAnimationFrame === 'function') {
    return ownerView
  }
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    return window
  }
  return globalThis
}
