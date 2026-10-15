import { expect, test } from 'vitest'
import { copy, exchange, replica } from './helpers'

test('concurrent opposite moves resolve identically without a cycle', () => {
  const a = replica()
  const page = a.graph.getPages()[0].id
  const first = a.graph.createNode('FRAME', page, { name: 'A' })
  const second = a.graph.createNode('FRAME', page, { name: 'B' })
  a.binding.flush()
  const b = replica(copy(a.project))
  a.graph.insertChildAt(first.id, second.id, 0)
  b.graph.insertChildAt(second.id, first.id, 0)
  a.binding.flush()
  b.binding.flush()
  exchange(a.project, b.project)
  for (const id of [first.id, second.id]) {
    expect(a.graph.getNode(id)?.parentId).toBe(b.graph.getNode(id)?.parentId)
    for (const graph of [a.graph, b.graph]) {
      const seen = new Set<string>()
      for (let node = graph.getNode(id); node; node = node.parentId ? graph.getNode(node.parentId) : undefined) {
        expect(seen.has(node.id)).toBe(false)
        seen.add(node.id)
      }
    }
  }
})

test('concurrent sibling insertion and reorder preserve a stable shared order', () => {
  const a = replica()
  const page = a.graph.getPages()[0].id
  const first = a.graph.createNode('RECTANGLE', page)
  const second = a.graph.createNode('RECTANGLE', page)
  a.binding.flush()
  const b = replica(copy(a.project))
  const addedA = a.graph.createNode('RECTANGLE', page)
  const addedB = b.graph.createNode('RECTANGLE', page)
  a.graph.insertChildAt(second.id, page, 0)
  b.graph.insertChildAt(addedB.id, page, 1)
  a.binding.flush()
  b.binding.flush()
  exchange(a.project, b.project)
  const ids = a.graph.getNode(page)?.childIds
  expect(ids).toEqual(b.graph.getNode(page)?.childIds)
  expect(new Set(ids)).toEqual(new Set([first.id, second.id, addedA.id, addedB.id]))
})
