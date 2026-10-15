import { afterEach } from 'vitest'
import * as Y from 'yjs'
import { createEditor } from '@exec-studio/core/editor'
import {
  bindProjectGraph, createOrigin, createProjectDoc, createProjectGraph,
  projectDocFrom, type Origin, type ProjectDoc
} from '../src'

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

export function replica(project = createProjectDoc({ id: 'canvas-test', title: 'Canvas' })) {
  let origin: Origin = createOrigin({ actor: 'person:test', clientId: 'client-a', label: 'Edit' })
  const graph = createProjectGraph(project)
  const editor = createEditor({ graph, skipInitialGraphSetup: true, loadFont: async () => null })
  editor.subscribeToGraph()
  const binding = bindProjectGraph(project, editor, () => origin)
  cleanups.push(() => { binding.destroy(); editor.dispose(); project.doc.destroy() })
  return { project, graph, editor, binding, setOrigin: (value: Origin) => { origin = createOrigin(value) } }
}

export function copy(project: ProjectDoc): ProjectDoc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(project.doc))
  return projectDocFrom(doc)
}

export function exchange(a: ProjectDoc, b: ProjectDoc) {
  const fromA = Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc))
  const fromB = Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc))
  Y.applyUpdate(a.doc, fromB)
  Y.applyUpdate(b.doc, fromA)
}
