import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createProjectDoc, isProjectEmpty } from '../src'
import { replica } from './helpers'

describe('isProjectEmpty', () => {
  test('a project nobody has touched is empty, even after a title change', () => {
    const { project, binding } = replica()
    binding.flush()
    project.meta.set('title', 'Pricing ideas')
    expect(isProjectEmpty(project)).toBe(true)
  })

  test('a project that has not been seeded yet is empty', () => {
    expect(isProjectEmpty(createProjectDoc({ id: 'cp_1', title: 'Untitled' }))).toBe(true)
  })

  test('a layer on a page is content', () => {
    const { project, graph, binding } = replica()
    graph.createNode('RECTANGLE', graph.getPages()[0].id, { name: 'Box' })
    binding.flush()
    expect(isProjectEmpty(project)).toBe(false)
  })

  test('a layer that was drawn and deleted again leaves the project empty', () => {
    const { project, graph, binding } = replica()
    const node = graph.createNode('RECTANGLE', graph.getPages()[0].id, { name: 'Box' })
    binding.flush()
    graph.deleteNode(node.id)
    binding.flush()
    expect(isProjectEmpty(project)).toBe(true)
  })

  test.each(['media', 'generations'] as const)('an entry in %s is content even with no layers', (table) => {
    const { project, binding } = replica()
    binding.flush()
    project[table].set('item', new Y.Map([['id', 'item']]))
    expect(isProjectEmpty(project)).toBe(false)
  })
})
