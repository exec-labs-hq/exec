import type * as Y from 'yjs'
import type { BindingEditor, ProjectBinding } from './binding-types'
import { bindCollabGraphEvents } from './graph-events'
import { createYjsGraphSync } from './graph-sync'
import { readGraphTables, writeGraphTables } from './graph-tables'
import { createOrigin, transact, type Origin } from './origins'
import type { ProjectDoc } from './project-doc'
import { TREE_MIGRATION_ORIGIN } from './shared-tree/migration'

export function bindProjectGraph(
  project: ProjectDoc,
  editor: BindingEditor,
  getOrigin: () => Origin,
  options?: { reuseImportedGraph?: boolean }
): ProjectBinding {
  let suppressGraph = false
  let suppressYjs = 0
  let currentOrigin: Origin | undefined
  let destroyed = false
  const sync = createYjsGraphSync({
    getStore: () => editor,
    getYdoc: () => project.doc,
    getYnodes: () => project.nodes,
    setSuppressYjsEvents: (value) => { suppressYjs += value ? 1 : -1 },
    syncTables: () => writeGraphTables(project, editor.graph)
  })
  const origin = () => currentOrigin ?? getOrigin()
  const events = bindCollabGraphEvents({
    store: editor,
    getYdoc: () => project.doc,
    getYnodes: () => project.nodes,
    getSuppressGraphSync: () => suppressGraph,
    getOrigin: origin,
    syncLocalEdit: (edit, captured) => sync.syncLocalEdit(edit, captured)
  })

  function writeTables(captured: Origin) {
    suppressYjs++
    try { transact(project, captured, () => writeGraphTables(project, editor.graph)) }
    finally { suppressYjs-- }
  }

  function onNodes(events: Y.YEvent<Y.Map<unknown>>[], transaction: Y.Transaction) {
    if (suppressYjs || transaction.origin === TREE_MIGRATION_ORIGIN) return
    suppressGraph = true
    try {
      sync.applyYjsToGraph(events)
      editor.requestRender()
    } finally { suppressGraph = false }
  }

  function onTables() {
    if (suppressYjs) return
    suppressGraph = true
    try {
      editor.graph.applyImportedStateDuring(() => readGraphTables(project, editor.graph))
      editor.requestRender()
    } finally { suppressGraph = false }
  }

  if (project.nodes.size === 0) {
    const seed = createOrigin({ actor: 'system:initialization', label: 'Initialize canvas' })
    sync.syncAllNodesToYjs(seed)
  } else {
    suppressGraph = true
    try {
      if (!options?.reuseImportedGraph) {
        editor.graph.nodes.clear()
        editor.graph.instanceIndex.clear()
        editor.graph.clearAbsPosCache()
      }
      sync.applyAllNodesToGraph(options?.reuseImportedGraph)
      readGraphTables(project, editor.graph)
    } finally { suppressGraph = false }
  }
  project.nodes.observeDeep(onNodes)
  for (const table of [project.variables, project.collections]) table.observeDeep(onTables)
  project.settings.observe(onTables)

  return {
    flush() {
      if (destroyed) return
      events.flush()
      writeTables(origin())
    },
    transact<T>(captured: Origin, fn: () => T): T {
      if (destroyed) throw new Error('The project binding is closed')
      events.flush()
      const previous = currentOrigin
      currentOrigin = createOrigin(captured)
      suppressYjs++
      try {
        return transact(project, currentOrigin, () => {
          const result = fn()
          events.flush()
          writeGraphTables(project, editor.graph)
          return result
        })
      } finally { suppressYjs--; currentOrigin = previous }
    },
    destroy() {
      if (destroyed) return
      events.destroy()
      writeTables(origin())
      destroyed = true
      project.nodes.unobserveDeep(onNodes)
      for (const table of [project.variables, project.collections]) table.unobserveDeep(onTables)
      project.settings.unobserve(onTables)
    }
  }
}
