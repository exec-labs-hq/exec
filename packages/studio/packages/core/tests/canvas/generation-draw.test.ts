import { describe, expect, test } from 'bun:test'

import { drawGenerationOverlay } from '#core/canvas/overlays/generation'
import type { GenerationOverlay, GenerationOverlayTheme } from '#core/canvas/overlays/generation-model'

const theme: GenerationOverlayTheme = {
  edge: '#112233',
  wash: '#445566',
  muted: '#778899',
  destructive: '#ff0000',
  sweep: '#ffffff',
  sweepMs: 1000,
  fadeMs: 200,
  reducedMotion: false
}

function harness(overlay: GenerationOverlay | null, existing = true, cornerRadius = 12) {
  const ops: string[] = []
  const strokes: Array<{ width: number; dash: unknown; color: unknown }> = []
  let shaders = 0
  let deleted = 0
  const paint = {
    setColor: () => {},
    setShader: (shader: unknown) => ops.push(shader ? 'shader' : 'unshader'),
    setStrokeWidth: (width: number) => strokes.push({ width, dash: null, color: null }),
    setPathEffect: (effect: unknown) => {
      if (effect) strokes[strokes.length - 1].dash = effect
    }
  }
  // Ten pixels a character, so a long label is wider than the placeholder.
  const font = {
    getGlyphIDs: (text: string) => Array.from(text, () => 1),
    getGlyphWidths: (ids: number[]) => ids.map(() => 10)
  }
  const ck = {
    Color4f: (r: number, g: number, b: number, a: number) => [r, g, b, a],
    LTRBRect: (...v: number[]) => v,
    RRectXY: (rect: number[], rx: number) => ({ rect, rx }),
    ClipOp: { Intersect: 1 },
    TileMode: { Clamp: 0 },
    PathEffect: { MakeDash: (v: number[]) => ({ dash: v, delete: () => {} }) },
    Shader: {
      MakeLinearGradient: () => {
        shaders += 1
        return { delete: () => (deleted += 1) }
      }
    }
  }
  const canvas = {
    save: () => {},
    restore: () => {},
    concat: () => {},
    scale: () => {},
    clipRRect: () => ops.push('clip'),
    drawRRect: (shape: { rx: number }) => ops.push(`rrect:${shape.rx}`),
    drawRect: () => ops.push('rect'),
    drawText: (text: string) => ops.push(`text:${text}`)
  }
  const r = {
    ck,
    zoom: 2,
    panX: 0,
    panY: 0,
    auxFill: paint,
    auxStroke: paint,
    labelFont: font,
    generationOverlay: overlay
  }
  const node = { id: 'n1', x: 0, y: 0, width: 200, height: 100, rotation: 0, cornerRadius }
  const graph = { getNode: (id: string) => (existing && id === 'n1' ? node : undefined) }
  return { r, graph, canvas, ops, strokes, counts: () => ({ shaders, deleted }) }
}

const item = (state: 'pending' | 'running' | 'done' | 'failed', since = performance.now()) => ({
  nodeId: 'n1',
  state,
  label: state === 'failed' ? 'Generation failed' : 'Warm sunrise',
  caption: '1 of 2',
  index: 1,
  total: 2,
  since
})

function draw(h: ReturnType<typeof harness>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  drawGenerationOverlay(h.r as any, h.canvas as any, h.graph as any)
}

describe('generation placeholders in the overlay pass (design 8.4)', () => {
  test('a pending item draws a solid card in the own radius of its node (12 here, scaling with the canvas like the outline around it), labels and one swept shader that is freed', () => {
    const h = harness({ items: [item('pending')], theme })
    draw(h)
    expect(h.strokes.at(-1)?.dash).toBeNull()
    expect(h.ops).toContain('rrect:12')
    expect(h.ops).toContain('text:Warm sunrise')
    expect(h.ops).toContain('text:1 of 2')
    expect(h.counts()).toEqual({ shaders: 1, deleted: 1 })
  })

  test('the placeholder takes the node radius so the hover outline hugs it', () => {
    const h = harness({ items: [item('pending')], theme }, true, 20)
    draw(h)
    expect(h.ops).toContain('rrect:20')
  })

  test('a long prompt is cut to the placeholder instead of running onto the work beside it', () => {
    const long = { ...item('pending'), label: 'a'.repeat(80) }
    const h = harness({ items: [long], theme })
    draw(h)
    // The placeholder is 400 screen pixels wide at zoom 2, so 384 remain inside the 8 pixel margins.
    const drawn = h.ops.find((op) => op.startsWith('text:a'))!.slice('text:'.length)
    expect(drawn.endsWith('…')).toBe(true)
    expect(drawn.length * 10).toBeLessThanOrEqual(384)
    expect(h.ops).toContain('text:1 of 2')
  })

  test('reduced motion draws no sweep but keeps the rounded outline', () => {
    const h = harness({ items: [item('running')], theme: { ...theme, reducedMotion: true } })
    draw(h)
    expect(h.counts().shaders).toBe(0)
    expect(h.ops.filter((op) => op.startsWith('rrect:')).length).toBe(2)
  })

  test('a failed item shows its message without a sweep', () => {
    const h = harness({ items: [item('failed')], theme })
    draw(h)
    expect(h.counts().shaders).toBe(0)
    expect(h.strokes.at(-1)?.dash).toBeNull()
    expect(h.ops).toContain('rrect:12')
    expect(h.ops).toContain('text:Generation failed')
  })

  test('a finished item draws nothing once its fade is over, and a missing node is skipped', () => {
    const over = harness({ items: [item('done', performance.now() - 5000)], theme })
    draw(over)
    expect(over.ops).toEqual([])
    const missing = harness({ items: [item('pending')], theme }, false)
    draw(missing)
    expect(missing.ops).toEqual([])
  })

  test('no overlay draws nothing', () => {
    const h = harness(null)
    draw(h)
    expect(h.ops).toEqual([])
  })
})
