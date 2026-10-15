import { isEqual } from 'es-toolkit/predicate'
import * as Y from 'yjs'
import type { SceneGraph } from '@exec-studio/scene-graph'
import type { ProjectDoc } from './project-doc'

function syncRecords<T extends object>(source: Map<string, T>, target: Y.Map<Y.Map<unknown>>) {
  for (const id of target.keys()) if (!source.has(id)) target.delete(id)
  for (const [id, value] of source) {
    let record = target.get(id)
    if (!record) {
      record = new Y.Map()
      target.set(id, record)
    }
    const fields = value as Record<string, unknown>
    for (const key of record.keys()) if (!(key in fields)) record.delete(key)
    for (const [key, field] of Object.entries(fields)) {
      if (!isEqual(record.get(key), field)) record.set(key, structuredClone(field))
    }
  }
}

function readRecords<T extends object>(source: Y.Map<Y.Map<unknown>>, target: Map<string, T>) {
  target.clear()
  for (const [id, value] of source) target.set(id, structuredClone(value.toJSON()) as T)
}

export function writeGraphTables(project: ProjectDoc, graph: SceneGraph): void {
  syncRecords(graph.variables, project.variables)
  syncRecords(graph.variableCollections, project.collections)
  const pages = graph.getPages().map((page) => page.id)
  if (!isEqual(project.pages.toArray(), pages)) {
    project.pages.delete(0, project.pages.length)
    project.pages.insert(0, pages)
  }
  const activeMode = Object.fromEntries(graph.activeMode)
  if (!isEqual(project.settings.get('activeMode'), activeMode)) project.settings.set('activeMode', activeMode)
  if (project.settings.get('documentColorSpace') !== graph.documentColorSpace) {
    project.settings.set('documentColorSpace', graph.documentColorSpace)
  }
}

export function readGraphTables(project: ProjectDoc, graph: SceneGraph): void {
  readRecords(project.variables, graph.variables)
  readRecords(project.collections, graph.variableCollections)
  const activeMode = project.settings.get('activeMode')
  graph.activeMode.clear()
  if (activeMode && typeof activeMode === 'object' && !Array.isArray(activeMode)) {
    for (const [id, value] of Object.entries(activeMode)) {
      if (typeof value === 'string') graph.activeMode.set(id, value)
    }
  }
  const colorSpace = project.settings.get('documentColorSpace')
  if (colorSpace === 'srgb' || colorSpace === 'display-p3') graph.documentColorSpace = colorSpace
}
