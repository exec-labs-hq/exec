import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createProjectGraph, UndoHistory } from '../src'
import { copy, exchange, replica } from './helpers'

describe('Project graph binding', () => {
  test('seeds once, preserves ids across reopen, and mirrors insert/update/delete without echo', () => {
    const a = replica()
    const page = a.graph.getPages()[0].id
    const node = a.graph.createNode('RECTANGLE', page, { name: 'Shape', x: 5 })
    a.binding.flush()
    const b = replica(copy(a.project))
    expect(b.graph.rootId).toBe(a.graph.rootId)
    expect(b.graph.getNode(node.id)?.x).toBe(5)
    let echoes = 0
    b.project.doc.on('update', (_update, origin) => { if (origin !== null) echoes++ })
    a.graph.updateNode(node.id, { x: 27, name: 'Moved' })
    a.binding.flush()
    exchange(a.project, b.project)
    expect(b.graph.getNode(node.id)?.x).toBe(27)
    expect(echoes).toBe(0)
    a.graph.deleteNode(node.id)
    a.binding.flush()
    exchange(a.project, b.project)
    expect(b.graph.getNode(node.id)).toBeUndefined()
    const reopened = createProjectGraph(a.project)
    expect([...reopened.getAllNodes()]).toEqual([...a.graph.getAllNodes()])
    expect(a.project.pages.toArray()).toEqual([page])
  })

  test('merges independent concurrent properties and creates collision-free ids after restart', () => {
    const a = replica()
    const page = a.graph.getPages()[0].id
    const node = a.graph.createNode('RECTANGLE', page, { x: 0, y: 0 })
    a.binding.flush()
    const b = replica(copy(a.project))
    a.graph.updateNode(node.id, { x: 14 })
    b.graph.updateNode(node.id, { y: 29 })
    const first = a.graph.createNode('RECTANGLE', page)
    const second = b.graph.createNode('RECTANGLE', page)
    a.binding.flush()
    b.binding.flush()
    expect(first.id).not.toBe(second.id)
    exchange(a.project, b.project)
    for (const graph of [a.graph, b.graph]) {
      expect(graph.getNode(node.id)).toMatchObject({ x: 14, y: 29 })
      expect(graph.getNode(first.id)).toBeDefined()
      expect(graph.getNode(second.id)).toBeDefined()
    }
    const restarted = createProjectGraph(a.project)
    const third = restarted.createNode('RECTANGLE', page)
    expect(a.project.nodes.has(third.id)).toBe(false)
  })

  test('captures actor before microtask flush and separates actor switches in one task', async () => {
    const a = replica()
    const history = new UndoHistory(a.project)
    const person = history.forActor('person:test', { clientId: 'client-a' })
    a.setOrigin({ actor: 'agent:run-1', runId: 'run-1', label: 'Agent change' })
    const node = a.graph.createNode('RECTANGLE', a.graph.getPages()[0].id)
    a.setOrigin({ actor: 'person:test', clientId: 'client-a', label: 'Person change' })
    await Promise.resolve()
    expect(person.undoStack).toHaveLength(0)
    expect(history.undoRun('run-1')).toBe(1)
    expect(a.graph.getNode(node.id)).toBeUndefined()
    history.destroy()
  })

  test('preserves nested binary geometry through Yjs and does not persist derived pictures', () => {
    const a = replica()
    const bytes = new Uint8Array([1, 2, 3, 4])
    const node = a.graph.createNode('VECTOR', a.graph.getPages()[0].id, {
      fillGeometry: [{ windingRule: 'NONZERO', commandsBlob: bytes }]
    })
    a.binding.flush()
    const b = replica(copy(a.project))
    expect(b.graph.getNode(node.id)?.fillGeometry[0].commandsBlob).toEqual(bytes)
    expect(a.project.nodes.get(node.id)?.has('textPicture')).toBe(false)
    expect(Y.encodeStateAsUpdate(a.project.doc).length).toBeGreaterThan(0)
  })

  test('writes one origin transaction for geometry, page order, variables and collections', () => {
    const a = replica()
    const updates: unknown[] = []
    a.project.doc.on('update', (_update, origin) => updates.push(origin))
    a.binding.transact({ actor: 'agent:tables', runId: 'tables', label: 'Create tokens' }, () => {
      const collection = a.graph.createCollection('Tokens')
      const variable = a.graph.createVariable('Space', 'FLOAT', collection.id, 8)
      a.graph.activeMode.set(collection.id, collection.defaultModeId)
      a.graph.createNode('RECTANGLE', a.graph.getPages()[0].id, {
        boundVariables: { width: variable.id }
      })
    })
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ actor: 'agent:tables', runId: 'tables' })
    const b = replica(copy(a.project))
    expect([...b.graph.variables]).toEqual([...a.graph.variables])
    expect([...b.graph.variableCollections]).toEqual([...a.graph.variableCollections])
    expect([...b.graph.activeMode]).toEqual([...a.graph.activeMode])
    expect(b.project.pages.toArray()).toEqual(a.project.pages.toArray())
  })
})
