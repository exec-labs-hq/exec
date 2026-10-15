import type * as Y from 'yjs'
import type { BindingEditor } from './binding-types'
import type { Origin } from './origins'
import type { YNodes } from './shared-tree/fields'
import { createLocalEdit, isLocalEditEmpty, type LocalEdit } from './shared-tree/sync'

type GraphBindingOptions = {
  store: BindingEditor
  getYdoc: () => Y.Doc | null
  getYnodes: () => YNodes | null
  getSuppressGraphSync: () => boolean
  getOrigin: () => Origin
  syncLocalEdit: (edit: LocalEdit, origin: Origin) => void
}

export function bindCollabGraphEvents({
  store,
  getYdoc,
  getYnodes,
  getSuppressGraphSync,
  syncLocalEdit,
  getOrigin
}: GraphBindingOptions) {
  let edit = createLocalEdit()
  let bound = true
  let origin: Origin | undefined

  function record(update: (pending: LocalEdit) => void) {
    if (getSuppressGraphSync() || store.graph.isApplyingImportedState || !getYdoc() || !getYnodes()) return
    const current = getOrigin()
    if (origin && (origin.actor !== current.actor || origin.runId !== current.runId || origin.clientId !== current.clientId)) flush()
    origin = current
    if (isLocalEditEmpty(edit)) queueMicrotask(flush)
    update(edit)
  }

  function flush() {
    const pending = edit
    edit = createLocalEdit()
    const captured = origin
    origin = undefined
    if (bound && captured && !isLocalEditEmpty(pending) && getYdoc() && getYnodes()) syncLocalEdit(pending, captured)
  }

  const unbinds = [
    store.onEditorEvent('node:updated', (id, changes) =>
      record((pending) => {
        // A direct parentId write, as a checkpoint restore makes, syncs as a move when it
        // differs from the shared tree; a childIds write re-keys the children out of order.
        pending.changed.add(id)
        if ('childIds' in changes) pending.reordered.add(id)
      })
    ),
    store.onEditorEvent('node:created', (node) =>
      record((pending) => {
        pending.changed.add(node.id)
        pending.placed.add(node.id)
      })
    ),
    store.onEditorEvent('node:reparented', (nodeId, oldParentId) =>
      record((pending) => {
        pending.changed.add(nodeId)
        pending.placed.add(nodeId)
        if (oldParentId) pending.previousParents.add(oldParentId)
      })
    ),
    store.onEditorEvent('node:reordered', (nodeId, _parentId, _index, previousParentId) =>
      record((pending) => {
        pending.placed.add(nodeId)
        if (previousParentId) pending.previousParents.add(previousParentId)
      })
    ),
    store.onEditorEvent('node:deleted', (id) => record((pending) => pending.deleted.add(id)))
  ]
  function destroy() {
    // An edit made just before leaving still reaches the room.
    if (!isLocalEditEmpty(edit)) flush()
    bound = false
    for (const unbind of unbinds) unbind()
  }
  return { flush, destroy }
}

