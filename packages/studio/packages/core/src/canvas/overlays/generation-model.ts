/**
 * Presentation-only generation overlay model (contracts 13.5). Pure data and timing: it
 * never reads or writes the document, an editor identity or history. Colors, timing and
 * reduced motion are supplied by the caller from existing Exec semantic tokens.
 */
export type GenerationOverlayState = 'pending' | 'running' | 'done' | 'failed'

export interface GenerationOverlayItem {
  readonly nodeId: string
  readonly state: GenerationOverlayState
  /** At most 80 characters. */
  readonly label: string
  /** At most 40 characters. */
  readonly caption: string
  /** 1..total. */
  readonly index: number
  /** 1..4. */
  readonly total: number
  /** Milliseconds on the frame clock: start for pending/running, completion for done. */
  readonly since: number
}

export interface GenerationOverlayTheme {
  readonly edge: string
  readonly wash: string
  readonly muted: string
  readonly destructive: string
  readonly sweep: string
  readonly sweepMs: number
  readonly fadeMs: number
  readonly reducedMotion: boolean
}

export interface GenerationOverlay {
  readonly items: readonly GenerationOverlayItem[]
  readonly theme: GenerationOverlayTheme
}

export const MAX_OVERLAY_ITEMS = 128
const STATES: readonly string[] = ['pending', 'running', 'done', 'failed']

function valid(item: GenerationOverlayItem): boolean {
  return (
    typeof item.nodeId === 'string' &&
    STATES.includes(item.state) &&
    item.label.length <= 80 &&
    item.caption.length <= 40 &&
    Number.isInteger(item.total) &&
    item.total >= 1 &&
    item.total <= 4 &&
    Number.isInteger(item.index) &&
    item.index >= 1 &&
    item.index <= item.total &&
    Number.isFinite(item.since)
  )
}

const ELLIPSIS = '…'

/**
 * `text` cut to fit `available` pixels, as measured by `measure`. A label that already fits is returned
 * unchanged. Otherwise it is cut at the last whole character that leaves room for an ellipsis, and ''
 * is returned when not even the ellipsis fits. Characters are code points, so an emoji is never split.
 */
export function fitLabel(
  text: string,
  available: number,
  measure: (text: string) => number
): string {
  if (measure(text) <= available) return text
  const characters = Array.from(text)
  const cut = (count: number) => characters.slice(0, count).join('').trimEnd() + ELLIPSIS
  let low = 0
  let high = characters.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (measure(cut(middle)) <= available) low = middle
    else high = middle - 1
  }
  return low > 0 && measure(cut(low)) <= available ? cut(low) : ''
}

/** At most 128 items, in order, skipping missing nodes and items that break the contract. */
export function visibleItems(
  overlay: GenerationOverlay | null,
  hasNode: (id: string) => boolean
): readonly GenerationOverlayItem[] {
  if (!overlay) return []
  const items: GenerationOverlayItem[] = []
  for (const item of overlay.items) {
    if (items.length >= MAX_OVERLAY_ITEMS) break
    if (valid(item) && hasNode(item.nodeId)) items.push(item)
  }
  return items
}

export interface ItemMotion {
  /** 0..1 position of the sweep, or null when not sweeping. */
  readonly sweep: number | null
  /** 0..1 opacity of the whole treatment. */
  readonly alpha: number
}

/** Reduced motion shows pending/running statically and gives a finished item no fade. */
export function motionOf(
  item: GenerationOverlayItem,
  theme: GenerationOverlayTheme,
  now: number
): ItemMotion {
  const elapsed = Math.max(0, now - item.since)
  if (item.state === 'failed') return { sweep: null, alpha: 1 }
  if (item.state === 'done') {
    if (theme.reducedMotion || theme.fadeMs <= 0) return { sweep: null, alpha: 0 }
    return { sweep: null, alpha: Math.max(0, 1 - elapsed / theme.fadeMs) }
  }
  if (theme.reducedMotion || theme.sweepMs <= 0) return { sweep: null, alpha: 1 }
  return { sweep: (elapsed % theme.sweepMs) / theme.sweepMs, alpha: 1 }
}

/** True only while a sweep is running or a completion fade is unfinished. */
export function needsFrame(
  items: readonly GenerationOverlayItem[],
  theme: GenerationOverlayTheme,
  now: number
): boolean {
  if (theme.reducedMotion) return false
  return items.some(
    (item) =>
      ((item.state === 'pending' || item.state === 'running') && theme.sweepMs > 0) ||
      (item.state === 'done' && theme.fadeMs > 0 && now - item.since < theme.fadeMs)
  )
}
