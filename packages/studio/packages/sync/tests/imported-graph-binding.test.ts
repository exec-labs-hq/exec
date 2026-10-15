import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createDefaultEditorState, createEditor } from '@exec-studio/core/editor'
import { writeProject } from '@exec-studio/project'
import {
  bindProjectGraph, createOrigin, createProjectDoc, createProjectGraph, UndoHistory, type ProjectDoc
} from '../src'
import * as codec from '../src/codec'
import { copy, exchange } from './helpers'
import { add, fixture } from '../../project/tests/fixture'

const cleanups: Array<() => void> = []
function retire() {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
}
afterEach(() => {
  retire()
  vi.restoreAllMocks()
})

function imported(project: ProjectDoc, currentPage?: string) {
  const graph = createProjectGraph(project)
  const editor = createEditor({
    graph, state: createDefaultEditorState(currentPage ?? project.pages.get(0) ?? graph.getPages()[0].id),
    skipInitialGraphSetup: true,
    loadFont: async () => null
  })
  editor.subscribeToGraph()
  cleanups.push(() => { editor.dispose(); project.doc.destroy() })
  return { project, graph, editor }
}

function bound(project: ProjectDoc, reuse = true, currentPage?: string) {
  const opened = imported(project, currentPage)
  const origin = createOrigin({ actor: 'person:import', clientId: String(project.doc.clientID), label: 'Edit' })
  const binding = reuse
    ? bindProjectGraph(project, opened.editor, () => origin, { reuseImportedGraph: true })
    : bindProjectGraph(project, opened.editor, () => origin)
  cleanups.push(() => binding.destroy())
  return { ...opened, binding }
}

const settle = async () => { for (let turn = 0; turn < 8; turn++) await Promise.resolve() }

test('binding 2,000 imported nodes repeats no field work and preserves identities and canonical files', async () => {
  const files = await fixture(2_000)
  try {
    files.project.doc.transact(() => {
      files.project.settings.set('activeMode', {})
      files.project.settings.set('documentColorSpace', 'srgb')
    })
    const before = await writeProject(files.dir, files.project)
    const bytes = await Promise.all(Object.keys(before.fileHashes).map(async (path) =>
      [path, await readFile(join(files.dir, path))] as const))
    const opened = imported(files.project)
    const identities = new Map(opened.graph.nodes)
    const fields = [...identities].map(([id, node]) => [id, codec.encodeNodeForYjs(node)])
    const create = vi.spyOn(opened.graph, 'createNodeWithId')
    const decode = vi.spyOn(codec, 'decodeNodeFromYjs')
    const update = vi.spyOn(opened.graph, 'updateNode')
    const binding = bindProjectGraph(files.project, opened.editor,
      () => createOrigin({ actor: 'system:import', label: 'Bind imported canvas' }),
      { reuseImportedGraph: true })
    cleanups.push(() => binding.destroy())
    expect({
      allocations: create.mock.calls.length,
      replaced: [...identities].filter(([id, node]) => opened.graph.getNode(id) !== node).length,
      decodes: decode.mock.calls.length,
      updates: update.mock.calls.length
    }).toEqual({ allocations: 0, replaced: 0, decodes: 0, updates: 0 })
    expect(opened.graph.nodes.size).toBe(2_002)
    expect([...opened.graph.nodes].map(([id, node]) => [id, codec.encodeNodeForYjs(node)])).toEqual(fields)
    binding.flush()
    const after = await writeProject(files.dir, files.project)
    expect(after.changedPaths).toEqual([])
    expect(after.fileHashes).toEqual(before.fileHashes)
    for (const [path, original] of bytes) expect(await readFile(join(files.dir, path))).toEqual(original)
  } finally {
    retire()
    await files.cleanup()
  }
})

test('default binding still rebuilds an imported graph and an empty opt-in still initializes', async () => {
  const files = await fixture(1)
  try {
    const opened = imported(files.project)
    const before = opened.graph.getNode('12:1')
    const create = vi.spyOn(opened.graph, 'createNodeWithId')
    const decode = vi.spyOn(codec, 'decodeNodeFromYjs')
    const binding = bindProjectGraph(files.project, opened.editor,
      () => createOrigin({ actor: 'system:default', label: 'Bind canvas' }))
    cleanups.push(() => binding.destroy())
    expect(create).toHaveBeenCalledTimes(3)
    expect(decode).toHaveBeenCalledTimes(3)
    expect(opened.graph.getNode('12:1')).not.toBe(before)
  } finally {
    retire()
    await files.cleanup()
  }
  const empty = bound(createProjectDoc({ id: 'empty', title: 'Empty' }))
  expect(empty.project.nodes.size).toBe(empty.graph.nodes.size)
  expect(empty.project.nodes.size).toBeGreaterThan(0)
  expect(empty.project.meta.get('treeFormat')).toBe(2)
})

test('opt-in preserves instance indexes and complete graph-table initialization', async () => {
  const files = await fixture(0)
  try {
    files.project.doc.transact(() => {
      add(files.project, '12:1', 'COMPONENT', '0:1')
      add(files.project, '12:2', 'INSTANCE', '0:1', { componentId: '12:1' })
      files.project.variables.set('variable', new Y.Map<unknown>([['name', 'Space']]))
      files.project.settings.set('documentColorSpace', 'display-p3')
    })
    const opened = imported(files.project)
    const instances = opened.graph.instanceIndex.get('12:1')
    const binding = bindProjectGraph(files.project, opened.editor,
      () => createOrigin({ actor: 'system:import', label: 'Bind canvas' }),
      { reuseImportedGraph: true })
    cleanups.push(() => binding.destroy())
    expect(opened.graph.instanceIndex.get('12:1')).toBe(instances)
    expect(instances).toEqual(new Set(['12:2']))
    expect(opened.graph.variables.get('variable')).toEqual({ name: 'Space' })
    expect(opened.graph.documentColorSpace).toBe('display-p3')
  } finally {
    retire()
    await files.cleanup()
  }
})

test('opt-in mirrors remote insert, delete, properties and reparenting without an echo', async () => {
  const files = await fixture(1)
  try {
    const a = bound(files.project)
    const b = bound(copy(a.project))
    const retained = b.graph.getNode('12:1')
    const decode = vi.spyOn(codec, 'decodeNodeFromYjs')
    const echoes = vi.fn()
    b.project.doc.on('update', (_update, origin) => { if (origin !== null) echoes() })
    const frame = a.graph.createNode('FRAME', '0:1', { name: 'Container' })
    a.graph.updateNode('12:1', { x: 87, name: 'Moved' })
    a.graph.reparentNode('12:1', frame.id)
    a.binding.flush()
    exchange(a.project, b.project)
    expect(b.graph.getNode('12:1')).toBe(retained)
    expect(retained).toMatchObject({ x: 87, name: 'Moved', parentId: frame.id })
    expect(decode).toHaveBeenCalled()
    expect(b.graph.getNode(frame.id)?.childIds).toContain('12:1')
    expect(echoes).not.toHaveBeenCalled()
    a.graph.deleteNode('12:1')
    a.binding.flush()
    exchange(a.project, b.project)
    expect(b.graph.getNode('12:1')).toBeUndefined()
  } finally {
    retire()
    await files.cleanup()
  }
})

test('initial field reuse preserves local edits and actor-specific undo and redo', async () => {
  const files = await fixture(1)
  try {
    const history = new UndoHistory(files.project)
    cleanups.push(() => history.destroy())
    const person = history.forActor('person:import', { clientId: String(files.project.doc.clientID) })
    const opened = bound(files.project)
    const { x, y } = opened.graph.getNode('12:1')!
    expect(person.undoStack).toHaveLength(0)
    opened.graph.updateNode('12:1', { x: x + 17 })
    opened.binding.flush()
    expect(files.project.nodes.get('12:1')?.get('x')).toBe(x + 17)
    opened.binding.transact(createOrigin({ actor: 'agent:reuse', runId: 'reuse', label: 'Agent edit' }),
      () => opened.graph.updateNode('12:1', { y: y + 31 }))
    person.undo()
    expect(opened.graph.getNode('12:1')).toMatchObject({ x, y: y + 31 })
    expect(history.undoRun('reuse')).toBe(1)
    expect(opened.graph.getNode('12:1')).toMatchObject({ x, y })
    person.redo()
    expect(opened.graph.getNode('12:1')).toMatchObject({ x: x + 17, y })
    expect(files.project.nodes.get('12:1')?.get('x')).toBe(x + 17)
  } finally {
    retire()
    await files.cleanup()
  }
})

test('new binding move clocks observe imported history and concurrent moves converge without cycles', async () => {
  const files = await fixture(0)
  try {
    const a = bound(files.project)
    const first = a.graph.createNode('FRAME', '0:1', { name: 'A' })
    const second = a.graph.createNode('FRAME', '0:1', { name: 'B' })
    const shape = a.graph.createNode('RECTANGLE', '0:1')
    a.binding.flush()
    a.graph.reparentNode(shape.id, first.id)
    a.binding.flush()
    const beforeClock = Number(a.project.meta.get('clock'))
    const b = bound(copy(a.project))
    b.graph.reparentNode(shape.id, second.id)
    b.binding.flush()
    expect(Number(b.project.meta.get('clock'))).toBeGreaterThan(beforeClock)
    exchange(a.project, b.project)
    expect(a.graph.getNode(shape.id)?.parentId).toBe(second.id)
    a.graph.insertChildAt(first.id, second.id, 0)
    b.graph.insertChildAt(second.id, first.id, 0)
    a.binding.flush()
    b.binding.flush()
    exchange(a.project, b.project)
    for (const id of [first.id, second.id, shape.id]) {
      expect(a.graph.getNode(id)?.parentId).toBe(b.graph.getNode(id)?.parentId)
      for (const graph of [a.graph, b.graph]) {
        const seen = new Set<string>()
        for (let node = graph.getNode(id); node; node = node.parentId ? graph.getNode(node.parentId) : undefined) {
          expect(seen.has(node.id)).toBe(false)
          seen.add(node.id)
        }
      }
    }
  } finally {
    retire()
    await files.cleanup()
  }
})

test('full opt-in application still migrates legacy placement and repairs an invalid current page', async () => {
  const files = await fixture(1)
  try {
    const modern = createProjectGraph(files.project)
    files.project.doc.transact(() => {
      for (const [id, node] of files.project.nodes) {
        node.set('parentId', modern.getNode(id)!.parentId)
        node.set('childIds', modern.getNode(id)!.childIds)
        for (const field of ['parents', 'page', 'orderKey']) node.delete(field)
      }
      files.project.meta.set('treeFormat', 1)
    })
    const opened = bound(files.project, true, 'missing-page')
    await settle()
    expect(files.project.meta.get('treeFormat')).toBe(2)
    expect(files.project.nodes.get('12:1')?.get('parents')).toBeInstanceOf(Y.Map)
    expect(files.project.nodes.get('12:1')?.has('parentId')).toBe(false)
    expect(opened.graph.getNode('12:1')?.parentId).toBe('0:1')
    expect(opened.editor.state.currentPageId).toBe('0:1')
  } finally {
    retire()
    await files.cleanup()
  }
})

test('destroy removes both binding directions and rejects further binding transactions', async () => {
  const files = await fixture(1)
  try {
    const opened = bound(files.project)
    opened.binding.destroy()
    opened.binding.destroy()
    const before = opened.graph.getNode('12:1')!.x
    files.project.nodes.get('12:1')!.set('x', 333)
    expect(opened.graph.getNode('12:1')!.x).toBe(before)
    opened.graph.updateNode('12:1', { x: 555 })
    opened.binding.flush()
    await settle()
    expect(files.project.nodes.get('12:1')!.get('x')).toBe(333)
    expect(() => opened.binding.transact(createOrigin({ actor: 'system:closed', label: 'Edit' }),
      () => undefined)).toThrow('closed')
  } finally {
    retire()
    await files.cleanup()
  }
})
