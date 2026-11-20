import { expect, test } from 'vitest'
import { SceneGraph } from '@exec-studio/scene-graph'
import {
  refreshSketchConnectorPages, refreshSketchConnectors, sketchBindingPatch, sketchLine
} from '@exec-studio/core/sketch'

function pageWithArrow(graph: SceneGraph, page: string) {
  const left = graph.createNode('RECTANGLE', page, { x: 0, y: 0, width: 100, height: 100 })
  const right = graph.createNode('RECTANGLE', page, { x: 300, y: 0, width: 100, height: 100 })
  const arrow = graph.createNode('LINE', page, {})
  graph.updateNode(arrow.id, {
    ...sketchLine({ x: 100, y: 50 }, { x: 300, y: 50 }),
    ...sketchBindingPatch(arrow, { start: left.id, end: right.id })
  })
  return { left, right, arrow }
}

function twoPages() {
  const graph = new SceneGraph()
  const [first] = graph.getPages()
  const second = graph.addPage('Second')
  return { graph, first: pageWithArrow(graph, first.id), second: pageWithArrow(graph, second.id), pages: [first.id, second.id] }
}

const moveRight = (graph: SceneGraph, id: string) => graph.updateNode(id, { x: 500 })

test('one pass refreshes only the pages it is given, and only for the changed shapes', () => {
  const { graph, first, second, pages } = twoPages()
  moveRight(graph, first.right.id)
  moveRight(graph, second.right.id)
  refreshSketchConnectorPages(graph, new Map([[pages[0], new Set([first.right.id])]]))
  expect(graph.getNode(first.arrow.id)?.width).toBeCloseTo(400)
  expect(graph.getNode(second.arrow.id)?.width).toBeCloseTo(200)
})

test('one pass with no changed shapes refreshes every arrow on each listed page', () => {
  const { graph, first, second, pages } = twoPages()
  moveRight(graph, first.right.id)
  moveRight(graph, second.right.id)
  refreshSketchConnectorPages(graph, new Map(pages.map(page => [page, undefined])))
  expect(graph.getNode(first.arrow.id)?.width).toBeCloseTo(400)
  expect(graph.getNode(second.arrow.id)?.width).toBeCloseTo(400)
})

test('a deleted target leaves that end where it was while the other end stays attached', () => {
  const { graph, first, pages } = twoPages()
  graph.deleteNode(first.right.id)
  graph.updateNode(first.left.id, { y: 100 })
  refreshSketchConnectors(graph, pages[0], new Set([first.left.id, first.right.id]))
  const arrow = graph.getNode(first.arrow.id)!
  // The start slides along the moved shape's edge toward the end, which stays at its last position (300, 50).
  expect([arrow.x, arrow.y]).toEqual([expect.closeTo(100), expect.closeTo(130)])
  expect(arrow.width).toBeCloseTo(Math.hypot(200, 80))
})
