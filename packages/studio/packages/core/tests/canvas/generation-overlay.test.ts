import { describe, expect, test } from 'bun:test'

import {
  fitLabel,
  MAX_OVERLAY_ITEMS,
  motionOf,
  needsFrame,
  visibleItems,
  type GenerationOverlay,
  type GenerationOverlayItem,
  type GenerationOverlayTheme
} from '#core/canvas/overlays/generation-model'

// New interface (contracts 13.5): no earlier behavior exists to be RED against.
const theme: GenerationOverlayTheme = {
  edge: 'edge',
  wash: 'wash',
  muted: 'muted',
  destructive: 'destructive',
  sweep: 'sweep',
  sweepMs: 1000,
  fadeMs: 400,
  reducedMotion: false
}
const item = (over: Partial<GenerationOverlayItem> = {}): GenerationOverlayItem => ({
  nodeId: 'n1',
  state: 'running',
  label: 'A sunrise',
  caption: '1 of 2',
  index: 1,
  total: 2,
  since: 0,
  ...over
})
const overlay = (items: GenerationOverlayItem[]): GenerationOverlay => ({ items, theme })
const all = () => true

describe('visibleItems', () => {
  test('returns nothing without an overlay and keeps order', () => {
    expect(visibleItems(null, all)).toEqual([])
    const items = [item({ nodeId: 'a' }), item({ nodeId: 'b', index: 2 })]
    expect(visibleItems(overlay(items), all).map((entry) => entry.nodeId)).toEqual(['a', 'b'])
  })

  test('skips missing nodes without dropping the rest', () => {
    const items = [item({ nodeId: 'gone' }), item({ nodeId: 'kept' })]
    const shown = visibleItems(overlay(items), (id) => id === 'kept')
    expect(shown.map((entry) => entry.nodeId)).toEqual(['kept'])
  })

  test('bounds the list at 128 items', () => {
    const items = Array.from({ length: 300 }, (_, index) => item({ nodeId: `n${index}` }))
    const shown = visibleItems(overlay(items), all)
    expect(shown).toHaveLength(MAX_OVERLAY_ITEMS)
    expect(shown[127].nodeId).toBe('n127')
  })

  test('drops items that break the contract bounds', () => {
    const bad = [
      item({ label: 'x'.repeat(81) }),
      item({ caption: 'x'.repeat(41) }),
      item({ total: 0 }),
      item({ total: 5 }),
      item({ index: 0 }),
      item({ index: 3, total: 2 }),
      item({ index: 1.5 }),
      item({ since: Number.NaN }),
      item({ state: 'cancelled' as never })
    ]
    expect(visibleItems(overlay(bad), all)).toEqual([])
    expect(visibleItems(overlay([item({ label: 'x'.repeat(80), caption: 'y'.repeat(40) })]), all)).toHaveLength(1)
  })

  test('does not mutate its input', () => {
    const items = [item()]
    const frozen = Object.freeze(items.map((entry) => Object.freeze({ ...entry })))
    expect(() => visibleItems({ items: frozen, theme }, all)).not.toThrow()
  })
})

describe('motionOf', () => {
  test('sweeps pending and running items on the sweep period', () => {
    expect(motionOf(item(), theme, 0)).toEqual({ sweep: 0, alpha: 1 })
    expect(motionOf(item(), theme, 250).sweep).toBe(0.25)
    expect(motionOf(item({ state: 'pending' }), theme, 1250).sweep).toBe(0.25)
  })

  test('fades a finished item out over fadeMs and then hides it', () => {
    const done = item({ state: 'done', since: 1000 })
    expect(motionOf(done, theme, 1000).alpha).toBe(1)
    expect(motionOf(done, theme, 1200).alpha).toBe(0.5)
    expect(motionOf(done, theme, 1400).alpha).toBe(0)
    expect(motionOf(done, theme, 9000).alpha).toBe(0)
  })

  test('keeps a failed item static and fully visible', () => {
    expect(motionOf(item({ state: 'failed' }), theme, 5000)).toEqual({ sweep: null, alpha: 1 })
  })

  test('reduced motion is static, with no sweep and no fade', () => {
    const calm = { ...theme, reducedMotion: true }
    expect(motionOf(item(), calm, 300)).toEqual({ sweep: null, alpha: 1 })
    expect(motionOf(item({ state: 'done' }), calm, 0)).toEqual({ sweep: null, alpha: 0 })
  })
})

describe('needsFrame', () => {
  test('is true while an item is pending or running', () => {
    expect(needsFrame([item()], theme, 10)).toBe(true)
    expect(needsFrame([item({ state: 'pending' })], theme, 10)).toBe(true)
  })

  test('is true only for an unfinished completion fade', () => {
    const done = item({ state: 'done', since: 0 })
    expect(needsFrame([done], theme, 399)).toBe(true)
    expect(needsFrame([done], theme, 400)).toBe(false)
  })

  test('is false for failed items, nothing, and reduced motion', () => {
    expect(needsFrame([], theme, 0)).toBe(false)
    expect(needsFrame([item({ state: 'failed' })], theme, 0)).toBe(false)
    expect(needsFrame([item()], { ...theme, reducedMotion: true }, 0)).toBe(false)
  })
})

describe('fitLabel', () => {
  const tenPerCharacter = (text: string) => text.length * 10

  test('keeps a label that already fits', () => {
    expect(fitLabel('sunrise', 70, tenPerCharacter)).toBe('sunrise')
  })

  test('cuts a long label at the last whole character that fits beside the ellipsis', () => {
    expect(fitLabel('warm sunrise over a lake', 55, tenPerCharacter)).toBe('warm…')
  })

  test('draws nothing when not even the ellipsis fits', () => {
    expect(fitLabel('warm sunrise', 5, tenPerCharacter)).toBe('')
  })
})
