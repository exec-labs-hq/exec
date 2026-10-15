import { expect, test } from 'vitest'
import * as Y from 'yjs'
import { createUndoPort, transact, UndoHistory } from '../src'
import { replica } from './helpers'

test('person undo and run undo preserve other actors and retain immutable media', () => {
  const a = replica()
  const node = a.graph.createNode('RECTANGLE', a.graph.getPages()[0].id, { x: 0, y: 0 })
  a.binding.flush()
  const history = new UndoHistory(a.project)
  const person = history.forActor('person:test', { clientId: 'client-a' })
  a.graph.updateNode(node.id, { x: 10 })
  a.binding.flush()
  a.binding.transact({ actor: 'agent:run-a', runId: 'run-a', label: 'Agent edit' }, () => {
    a.graph.updateNode(node.id, { y: 30 })
  })
  const media = new Y.Map<unknown>()
  media.set('hash', 'retained')
  a.project.media.set('retained', media)
  person.undo()
  expect(a.graph.getNode(node.id)).toMatchObject({ x: 0, y: 30 })
  expect(history.undoRun('run-a')).toBe(1)
  expect(a.graph.getNode(node.id)).toMatchObject({ x: 0, y: 0 })
  expect(a.project.media.has('retained')).toBe(true)
  history.destroy()
})

test('origins separate browser clients and run stacks exist before the first run mutation', () => {
  const a = replica()
  const history = new UndoHistory(a.project)
  const first = history.forActor('person:test', { clientId: 'client-a' })
  transact(a.project, { actor: 'person:test', clientId: 'client-b', label: 'Other window' }, () => {
    a.project.settings.set('otherWindow', true)
  })
  expect(first.canUndo()).toBe(false)
  transact(a.project, { actor: 'agent:run-b', runId: 'run-b', label: 'Generation' }, () => {
    a.project.generations.set('pending', new Y.Map([['state', 'pending']]))
  })
  expect(history.undoRun('run-b')).toBe(1)
  expect(a.project.generations.has('pending')).toBe(false)
  history.destroy()
})

test('bounded actor history drops oldest steps', () => {
  const a = replica()
  const history = new UndoHistory(a.project)
  const manager = history.forActor('person:bounded', { limit: 2 })
  for (let value = 1; value <= 3; value++) {
    manager.stopCapturing()
    transact(a.project, { actor: 'person:bounded', label: `Set ${value}` }, () => {
      a.project.settings.set('bounded', value)
    })
  }
  expect(manager.undoStack).toHaveLength(2)
  manager.undo()
  manager.undo()
  expect(a.project.settings.get('bounded')).toBe(1)
  history.destroy()
})

test('the structural port ignores committed closures and rolls back a provisional batch', () => {
  const a = replica()
  const node = a.graph.createNode('RECTANGLE', a.graph.getPages()[0].id, { x: 0 })
  a.binding.flush()
  const history = new UndoHistory(a.project)
  const undo = createUndoPort({ history, actor: 'person:test', clientId: 'client-a', flush: () => a.binding.flush() })
  let closureCalls = 0
  const edit = (x: number, label: string) => ({
    label, forward: () => { closureCalls++; a.graph.updateNode(node.id, { x }) },
    inverse: () => { throw new Error('Committed inverse must not run') }
  })
  undo.execute(edit(12, 'Move'))
  expect(undo.undo()).toBe('Move')
  expect(a.graph.getNode(node.id)?.x).toBe(0)
  expect(undo.redo()).toBe('Move')
  expect(a.graph.getNode(node.id)?.x).toBe(12)
  expect(closureCalls).toBe(1)
  expect(() => undo.runBatch('Failed', () => {
    undo.execute(edit(55, 'Tentative'))
    throw new Error('Stop batch')
  })).toThrow('Stop batch')
  expect(a.graph.getNode(node.id)?.x).toBe(12)
  expect(undo.undoLabel).toBe('Move')
  history.destroy()
})

test('nested committed batches form one reversible step and coalesced edits preserve the first value', () => {
  const a = replica()
  const node = a.graph.createNode('RECTANGLE', a.graph.getPages()[0].id, { x: 0, y: 0 })
  a.binding.flush()
  const history = new UndoHistory(a.project)
  const undo = createUndoPort({ history, actor: 'person:test', clientId: 'client-a', flush: () => a.binding.flush() })
  const edit = (fields: { x?: number; y?: number }, coalesceKey?: string) => ({
    label: 'Move', coalesceKey,
    forward: () => a.graph.updateNode(node.id, fields), inverse: () => {}
  })
  undo.runBatch('Position', () => {
    undo.execute(edit({ x: 10 }))
    undo.runBatch('Vertical', () => undo.execute(edit({ y: 20 })))
  })
  expect(undo.undo()).toBe('Position')
  expect(a.graph.getNode(node.id)).toMatchObject({ x: 0, y: 0 })
  expect(undo.canUndo).toBe(false)
  undo.execute(edit({ x: 15 }, 'drag'))
  undo.execute(edit({ x: 25 }, 'drag'))
  expect(undo.undo()).toBe('Move')
  expect(a.graph.getNode(node.id)?.x).toBe(0)
  history.destroy()
})
