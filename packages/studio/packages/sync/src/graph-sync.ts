import * as Y from 'yjs'

import type { SceneGraph } from '@exec-studio/scene-graph'
import { siblingOrderKeys } from '@exec-studio/scene-graph/order-keys'

import { decodeNodeFromYjs, syncEncodedNodeToYMap } from './codec'
import {
  claimRoot,
  markTreeFormat,
  writeOrderKey,
  writePage,
  writeParentEntry,
  writeRootEntries,
  type YNodes
} from './shared-tree/fields'
import { migrateLegacyLayers, TREE_MIGRATION_ORIGIN } from './shared-tree/migration'
import {
  applySharedTree,
  createLocalEdit,
  createSharedTree,
  isLocalEditEmpty,
  keepSharedLayers,
  pageOf,
  recordLocalLayers,
  writeLocalPlacement,
  type LocalEdit,
  type SharedTree
} from './shared-tree/sync'
import type { BindingEditor } from './binding-types'
import { createOrigin, type Origin } from './origins'

type YjsGraphSyncOptions = {
  getStore: () => BindingEditor
  getYdoc: () => Y.Doc | null
  getYnodes: () => YNodes | null
  setSuppressYjsEvents: (value: boolean) => void
  syncTables: () => void
}

export function createYjsGraphSync({
  getStore,
  getYdoc,
  getYnodes,
  setSuppressYjsEvents,
  syncTables
}: YjsGraphSyncOptions) {
  let pendingPageSwitch: { store: BindingEditor; pageId: string } | undefined
  let shared: SharedTree | null = null

  function sharedTreeOf(ydoc: Y.Doc): SharedTree {
    if (shared?.ydoc !== ydoc) {
      shared = createSharedTree(ydoc, () => getStore().graph, getYnodes)
    }
    return shared
  }

  function writeNode(graph: SceneGraph, ynodes: YNodes, nodeId: string): void {
    const node = graph.getNode(nodeId)
    if (!node) return
    let ynode = ynodes.get(nodeId)
    if (!ynode) {
      ynode = new Y.Map()
      ynodes.set(nodeId, ynode)
    }
    syncEncodedNodeToYMap(node, ynode)

  }

  /** Writes one local edit: changed layers' fields, deletions, and where layers now sit. */
  function syncLocalEdit(edit: LocalEdit, origin: Origin) {
    const graph = getStore().graph
    const ydoc = getYdoc()
    const ynodes = getYnodes()
    if (!ydoc || !ynodes) return
    const tree = sharedTreeOf(ydoc)
    setSuppressYjsEvents(true)
    try {
      ydoc.transact(() => {
        for (const id of edit.deleted) {
          if (graph.getNode(id)) {
            // Deleted and restored within the edit, as an undo can.
            edit.changed.add(id)
            edit.placed.add(id)
            continue
          }
          ynodes.delete(id)
          tree.tree.deleteLayer(id)
        }
        keepSharedLayers(tree, graph, edit)
        for (const id of edit.changed) writeNode(graph, ynodes, id)
        for (const id of edit.placed) if (!ynodes.has(id)) writeNode(graph, ynodes, id)
        writeLocalPlacement(tree, graph, ynodes, ydoc.getMap('meta'), edit)
        syncTables()
      }, createOrigin(origin))
    } catch (error) {
      throw error
    } finally {
      setSuppressYjsEvents(false)
    }
  }

  function syncNodeToYjs(nodeId: string, origin: Origin) {
    const edit = createLocalEdit()
    edit.changed.add(nodeId)
    syncLocalEdit(edit, origin)
  }

  /**
   * Shares this peer's whole document, as Share does: every layer, its parent with counter 0, its
   * order, and its page, with its root as the room's.
   */
  function syncAllNodesToYjs(origin: Origin) {
    const graph = getStore().graph
    const ydoc = getYdoc()
    const ynodes = getYnodes()
    if (!ydoc || !ynodes) return
    setSuppressYjsEvents(true)
    try {
      ydoc.transact(() => {
        for (const node of graph.getAllNodes()) writeNode(graph, ynodes, node.id)
        for (const node of graph.getAllNodes()) {
          const ynode = ynodes.get(node.id)
          if (!ynode) continue
          if (node.parentId === null) writeRootEntries(ynode)
          const pageId = pageOf(graph, node.id)
          if (pageId !== undefined) writePage(ynode, pageId)
          const children = node.childIds.filter((id) => graph.getNode(id)?.parentId === node.id)
          const keys = siblingOrderKeys(children.map(() => undefined))
          children.forEach((childId, index) => {
            const child = ynodes.get(childId)
            if (!child) return
            writeParentEntry(child, node.id, 0)
            writeOrderKey(child, keys[index])
          })
        }
        claimRoot(ydoc.getMap('meta'), graph.rootId)
        markTreeFormat(ydoc.getMap('meta'))
        syncTables()
      }, createOrigin(origin))
      recordLocalLayers(sharedTreeOf(ydoc), ynodes, ydoc.getMap('meta'), ynodes.keys())
    } catch (error) {
      throw error
    } finally {
      setSuppressYjsEvents(false)
    }
  }

  function applyYjsToGraph(events: Y.YEvent<Y.Map<unknown>>[]) {
    const ydoc = getYdoc()
    const ynodes = getYnodes()
    if (!ydoc || !ynodes) return
    const changed = new Set<string>()
    const deleted = new Set<string>()
    for (const event of events) {
      if (event.target === ynodes) {
        for (const [key, change] of event.changes.keys) {
          if (change.action === 'delete') deleted.add(key)
          else changed.add(key)
        }
        continue
      }
      // The path from the nodes map starts with the layer's id, whether its own field changed
      // or an entry of its nested parents map did.
      const [nodeId] = event.path
      if (typeof nodeId === 'string') changed.add(nodeId)
    }

    applyChanges(changed, deleted)
  }

  function applyAllNodesToGraph(reuseImportedFields?: boolean) {
    const ynodes = getYnodes()
    if (ynodes) applyChanges(new Set(ynodes.keys()), new Set(), reuseImportedFields)
  }

  function applyChanges(changed: Set<string>, deleted: Set<string>, reuseImportedFields?: boolean) {
    const store = getStore()
    const ydoc = getYdoc()
    const ynodes = getYnodes()
    if (!ydoc || !ynodes) return
    store.graph.applyImportedStateDuring(() => {
      migrateLegacyLayers(ydoc, ynodes, ydoc.getMap('meta'), changed)
      if (!reuseImportedFields) {
        for (const nodeId of changed) {
          const ynode = ynodes.get(nodeId)
          if (ynode) applyYnodeToGraph(store.graph, nodeId, ynode)
        }
      }
      const gone = [...deleted].filter((nodeId) => !ynodes.has(nodeId))
      // Moves go first, so a layer moved out of a deleted parent survives the deletion.
      applySharedTree(sharedTreeOf(ydoc), store.graph, ynodes, ydoc.getMap('meta'), changed, gone)
      for (const nodeId of gone) store.graph.deleteNode(nodeId)
    })
    ensureCurrentPageExists(store)
  }

  /** Applies a layer's own fields; `applySharedTree` places it in the tree afterwards. */
  function applyYnodeToGraph(graph: SceneGraph, nodeId: string, ynode: Y.Map<unknown>) {
    const props = decodeNodeFromYjs(ynode)
    if (graph.getNode(nodeId)) {
      graph.updateNode(nodeId, props)
      return
    }
    const type = props.type
    if (type) graph.createNodeWithId(nodeId, type, null, { ...props, childIds: [] })
  }

  function ensureCurrentPageExists(store: BindingEditor) {
    const pages = store.graph.getPages()
    if (pages.some((page) => page.id === store.state.currentPageId)) return
    if (pages.length === 0) return
    const pageId = pages[0].id
    if (pendingPageSwitch?.store === store && pendingPageSwitch.pageId === pageId) return
    const pending = { store, pageId }
    pendingPageSwitch = pending
    void store
      .switchPage(pageId)
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') return
        console.error('Unable to show the current project page', error)
      })
      .finally(() => {
        if (pendingPageSwitch === pending) pendingPageSwitch = undefined
      })
  }

  return { syncNodeToYjs, syncLocalEdit, syncAllNodesToYjs, applyYjsToGraph, applyAllNodesToGraph }
}
