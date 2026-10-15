import * as Y from 'yjs'
import type { UndoEntry, UndoPort } from '@exec-studio/scene-graph/undo'
import type { UndoHistory } from './undo-history'

interface Options {
  history: UndoHistory
  actor: string
  clientId?: string
  runId?: string
  flush: () => void
  onChange?: () => void
}

type Item = Y.UndoManager['undoStack'][number]
interface Batch { label: string; depth: number; entries: UndoEntry[]; coalesceKey?: string }

export function createUndoPort(options: Options): UndoPort {
  const manager = options.history.forActor(options.actor, { clientId: options.clientId, runId: options.runId })
  const batches: Batch[] = []
  let previousKey: string | undefined
  const notify = () => options.onChange?.()
  const label = (item?: Item): string | null => item ? String(item.meta.get('label') ?? 'Edit canvas') : null
  const entry = (item?: Item): UndoEntry | undefined => item ? {
    label: label(item)!, forward: () => { manager.redo() }, inverse: () => { manager.undo() },
    coalesceKey: item.meta.get('coalesceKey') as string | undefined
  } : undefined

  function mergeSince(depth: number, text: string, coalesceKey?: string) {
    const items = manager.undoStack.slice(depth)
    const first = items[0]
    if (!first) return
    first.insertions = Y.mergeDeleteSets(items.map((item) => item.insertions))
    first.deletions = Y.mergeDeleteSets(items.map((item) => item.deletions))
    first.meta.set('label', text)
    first.meta.set('coalesceKey', coalesceKey)
    manager.undoStack.splice(depth, items.length, first)
  }

  const port: UndoPort = {
    apply(item) { port.execute(item) },
    execute(item) { item.forward(); port.record(item) },
    push(item) { port.record(item) },
    record(item) {
      const batch = batches.at(-1)
      if (batch) {
        batch.entries.push(item)
        return
      }
      // The engine records after the forward edit. Flush it into Yjs before
      // closing this capture group; closures never become committed history.
      if (!item.coalesceKey || previousKey !== item.coalesceKey) manager.stopCapturing()
      options.flush()
      const last = manager.undoStack.at(-1)
      if (last) {
        last.meta.set('label', item.label)
        last.meta.set('coalesceKey', item.coalesceKey)
      }
      if (!item.coalesceKey) manager.stopCapturing()
      previousKey = item.coalesceKey
      notify()
    },
    undo() {
      options.flush()
      manager.stopCapturing()
      const text = label(manager.undoStack.at(-1))
      if (!manager.undo()) return null
      manager.redoStack.at(-1)?.meta.set('label', text)
      previousKey = undefined
      notify()
      return text
    },
    redo() {
      options.flush()
      manager.stopCapturing()
      const text = label(manager.redoStack.at(-1))
      if (!manager.redo()) return null
      manager.undoStack.at(-1)?.meta.set('label', text)
      previousKey = undefined
      notify()
      return text
    },
    beginBatch(text, coalesceKey) {
      options.flush()
      manager.stopCapturing()
      batches.push({ label: text, depth: manager.undoStack.length, entries: [], coalesceKey })
    },
    commitBatch() {
      const batch = batches.pop()
      if (!batch) return
      options.flush()
      mergeSince(batch.depth, batch.label, batch.coalesceKey)
      const parent = batches.at(-1)
      if (parent) parent.entries.push(...batch.entries)
      else if (manager.undoStack.length > batch.depth) {
        if (batch.coalesceKey && previousKey === batch.coalesceKey && batch.depth > 0) {
          mergeSince(batch.depth - 1, batch.label, batch.coalesceKey)
        }
        previousKey = batch.coalesceKey
        manager.stopCapturing()
        notify()
      }
    },
    runBatch<T>(text: string, fn: () => T, coalesceKey?: string): T {
      port.beginBatch(text, coalesceKey)
      try { const result = fn(); port.commitBatch(); return result }
      catch (error) { port.rollbackBatch(); throw error }
    },
    rollbackBatch() {
      const batch = batches.pop()
      if (!batch) return
      options.flush()
      manager.stopCapturing()
      while (manager.undoStack.length > batch.depth) manager.undo()
      manager.redoStack = []
      notify()
    },
    discardBatches() { batches.length = 0; manager.stopCapturing() },
    clear() { manager.clear(); batches.length = 0; previousKey = undefined; notify() },
    peekUndo(depth = 0) { return entry(manager.undoStack.at(-1 - depth)) },
    peekRedo(depth = 0) { return entry(manager.redoStack.at(-1 - depth)) },
    get isBatching() { return batches.length > 0 },
    get canUndo() { return manager.undoStack.length > 0 },
    get canRedo() { return manager.redoStack.length > 0 },
    get undoLabel() { return label(manager.undoStack.at(-1)) },
    get redoLabel() { return label(manager.redoStack.at(-1)) }
  }
  return port
}
