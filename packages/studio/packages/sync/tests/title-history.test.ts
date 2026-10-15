import { expect, test } from 'vitest'
import { transact, UndoHistory } from '../src'
import { replica } from './helpers'

test('project title participates in the same authenticated person history', () => {
  const a = replica()
  const history = new UndoHistory(a.project)
  const manager = history.forActor('person:test', { clientId: 'client-a' })
  transact(a.project, { actor: 'person:test', clientId: 'client-a', label: 'Rename canvas' }, () => {
    a.project.meta.set('title', 'Renamed')
  })
  expect(manager.undoStack).toHaveLength(1)
  manager.undo()
  expect(a.project.meta.get('title')).toBe('Canvas')
  manager.redo()
  expect(a.project.meta.get('title')).toBe('Renamed')
  history.destroy()
})

test('undoing a move clock does not decrease the next observed parent counter', () => {
  const a = replica()
  const page = a.graph.getPages()[0].id
  const first = a.graph.createNode('FRAME', page)
  const second = a.graph.createNode('FRAME', page)
  const node = a.graph.createNode('RECTANGLE', first.id)
  a.binding.flush()
  const history = new UndoHistory(a.project)
  const manager = history.forActor('person:test', { clientId: 'client-a' })
  manager.stopCapturing()
  a.binding.transact({ actor: 'person:test', clientId: 'client-a', label: 'Move' }, () => {
    a.graph.reparentNode(node.id, second.id)
  })
  const moved = Number(a.project.meta.get('clock'))
  manager.undo()
  manager.stopCapturing()
  a.binding.transact({ actor: 'person:test', clientId: 'client-a', label: 'Move again' }, () => {
    a.graph.reparentNode(node.id, second.id)
  })
  expect(Number(a.project.meta.get('clock'))).toBeGreaterThan(moved)
  expect(a.graph.getNode(node.id)?.parentId).toBe(second.id)
  history.destroy()
})
