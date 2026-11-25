import { describe, expect, test } from 'bun:test'

import { SceneGraph } from '@exec-studio/scene-graph'

import { drawHoverHighlight } from '#core/canvas/overlays/hover'
import { groupCornerRadii } from '#core/canvas/overlays/group-corners'

/** A page holding a group of rectangles, laid out in the group's own space. */
function scene(children: Array<{ x: number; y: number; width: number; height: number; cornerRadius?: number }>) {
  const graph = new SceneGraph()
  const page = graph.createNode('CANVAS', graph.rootId, { name: 'Page' })
  const group = graph.createNode('GROUP', page.id, { name: 'Group', width: 0, height: 0 })
  for (const child of children) graph.createNode('RECTANGLE', group.id, child)
  const width = Math.max(...children.map((c) => c.x + c.width))
  const height = Math.max(...children.map((c) => c.y + c.height))
  graph.updateNode(group.id, { width, height })
  return { graph, group: graph.getNode(group.id)! }
}

describe('the hover outline', () => {
  test('one rounded card: the group rounds as the card does', () => {
    const { graph, group } = scene([{ x: 0, y: 0, width: 320, height: 96, cornerRadius: 12 }])
    expect(groupCornerRadii(graph, group)).toEqual([12, 12, 12, 12])
  })

  test('two cards side by side: only the corners a card actually reaches are rounded', () => {
    const { graph, group } = scene([
      { x: 0, y: 0, width: 100, height: 100, cornerRadius: 12 },
      { x: 120, y: 0, width: 100, height: 60, cornerRadius: 8 }
    ])
    // Top-left from the first card, top-right from the second; the bottom-right corner is empty space.
    expect(groupCornerRadii(graph, group)).toEqual([12, 8, 0, 12])
  })

  test('square contents, or nothing at a corner, leave the group square', () => {
    const { graph, group } = scene([{ x: 0, y: 0, width: 50, height: 50 }])
    expect(groupCornerRadii(graph, group)).toBeNull()
  })

  test('hover draws the rounded group outline, and a plain node as before', () => {
    const { graph, group } = scene([{ x: 0, y: 0, width: 320, height: 96, cornerRadius: 12 }])
    const calls: string[] = []
    const paint = { setStrokeWidth: () => {}, setColor: () => {}, setPathEffect: () => {} }
    const r = {
      zoom: 1, panX: 0, panY: 0, auxStroke: paint, outlineColor: () => 0,
      ck: { LTRBRect: (...v: number[]) => v },
      strokeNodeShape: () => calls.push('shape')
    }
    const canvas = { save: () => {}, restore: () => {}, concat: () => {}, drawRRect: () => calls.push('rrect') }
    drawHoverHighlight(r as never, canvas as never, graph, group.id)
    expect(calls).toEqual(['rrect'])
    const rect = graph.getNode(group.id)!.childIds[0]!
    drawHoverHighlight(r as never, canvas as never, graph, rect)
    expect(calls).toEqual(['rrect', 'shape'])
  })
  test('a ready audio card draws its own surface, so the canvas adds no hover outline around it', () => {
    const { graph, group } = scene([{ x: 0, y: 0, width: 320, height: 96 }])
    const id = group.childIds[0]!
    graph.updateNode(id, { media: { kind: 'audio', hash: 'a'.repeat(40), ext: 'mp3' } })
    const calls: string[] = []
    const paint = { setStrokeWidth: () => {}, setColor: () => {}, setPathEffect: () => {} }
    const r = {
      zoom: 1, panX: 0, panY: 0, auxStroke: paint, outlineColor: () => 0,
      ck: { LTRBRect: (...v: number[]) => v },
      strokeNodeShape: () => calls.push('shape')
    }
    const canvas = { save: () => {}, restore: () => {}, concat: () => {}, drawRRect: () => calls.push('rrect') }
    drawHoverHighlight(r as never, canvas as never, graph, id)
    expect(calls).toEqual([])
    // Still generating: no card yet, so the canvas outline stays.
    graph.updateNode(id, { media: { kind: 'audio', pending: true } })
    drawHoverHighlight(r as never, canvas as never, graph, id)
    expect(calls).toEqual(['shape'])
  })
});
