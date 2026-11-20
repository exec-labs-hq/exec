import * as Y from 'yjs'
import { StudioOrigin } from './origins'
import type { ProjectDoc } from './project-doc'

export interface ActorUndoOptions {
  clientId?: string
  runId?: string
  limit?: number
}

export interface UndoHistoryOptions {
  acceptOrigin?: (origin: StudioOrigin) => boolean
}

const MAX_RUN_ITEMS = 2000
const PERSON_ITEMS = 200

export class UndoHistory {
  private readonly actors = new Map<string, Y.UndoManager>()
  private readonly runs = new Map<string, Y.UndoManager>()
  private destroyed = false
  private readonly beforeTransaction: (transaction: Y.Transaction) => void

  constructor(private readonly project: ProjectDoc, private readonly options: UndoHistoryOptions = {}) {
    this.beforeTransaction = (transaction) => {
      if (this.project.doc.share.has('timeline')) {
        const tl = this.project.doc.getMap('timeline')
        for (const existing of [...this.actors.values(), ...this.runs.values()]) {
          existing.addToScope(tl)
        }
      }
      const origin = transaction.origin
      if (!(origin instanceof StudioOrigin) || origin.actor.startsWith('system:') ||
        !this.acceptOrigin(origin)) return
      this.forActor(origin.actor, { clientId: origin.clientId, runId: origin.runId })
      if (origin.runId && !this.runs.has(origin.runId)) {
        this.runs.set(origin.runId, this.manager((candidate) => candidate.runId === origin.runId, MAX_RUN_ITEMS))
      }
    }
    project.doc.on('beforeTransaction', this.beforeTransaction)
  }

  forActor(actor: string, options: ActorUndoOptions = {}): Y.UndoManager {
    if (this.destroyed) throw new Error('The undo history is closed')
    const key = JSON.stringify([actor, options.clientId ?? null, options.runId ?? null])
    let manager = this.actors.get(key)
    if (!manager) {
      const limit = options.limit ?? (actor.startsWith('person:') ? PERSON_ITEMS : MAX_RUN_ITEMS)
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RUN_ITEMS) {
        throw new Error('Undo history limit must be between 1 and 2000')
      }
      manager = this.manager((origin) => origin.actor === actor &&
        (options.clientId === undefined || origin.clientId === options.clientId) &&
        (options.runId === undefined || origin.runId === options.runId), limit)
      this.actors.set(key, manager)
    }
    return manager
  }

  releaseClient(actor: string, clientId: string): void {
    if (!actor.startsWith('person:') || clientId.length === 0)
      throw new Error('Only nonempty person client history can be released')
    for (const [key, manager] of this.actors) {
      const [ownerActor, ownerClient] = JSON.parse(key) as [string, string | null, string | null]
      if (ownerActor === actor && ownerClient === clientId) {
        manager.destroy()
        this.actors.delete(key)
      }
    }
  }

  undoRun(runId: string): number {
    const manager = this.runs.get(runId)
    if (!manager) return 0
    manager.stopCapturing()
    let undone = 0
    while (manager.undoStack.length > 0 && undone < MAX_RUN_ITEMS) {
      if (manager.undo()) undone++
    }
    return undone
  }

  clear(): void {
    for (const manager of [...this.actors.values(), ...this.runs.values()]) manager.clear()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.project.doc.off('beforeTransaction', this.beforeTransaction)
    for (const manager of [...this.actors.values(), ...this.runs.values()]) manager.destroy()
    this.actors.clear()
    this.runs.clear()
  }

  private acceptOrigin(origin: StudioOrigin): boolean {
    return this.options.acceptOrigin?.(origin) ?? true
  }

  private manager(matches: (origin: StudioOrigin) => boolean, limit: number): Y.UndoManager {
    let manager: Y.UndoManager
    manager = new Y.UndoManager([
      this.project.meta, this.project.nodes, this.project.pages, this.project.variables,
      this.project.collections, this.project.settings, this.project.generations,
      ...(this.project.doc.share.has('timeline') ? [this.project.doc.getMap('timeline')] : [])
    ], {
      trackedOrigins: new Set([StudioOrigin]),
      captureTimeout: 500,
      captureTransaction: (transaction) => transaction.origin === manager ||
        (transaction.origin instanceof StudioOrigin && matches(transaction.origin) &&
          this.acceptOrigin(transaction.origin))
    })
    const recorded = ({ stackItem, origin }: { stackItem: Y.UndoManager['undoStack'][number]; origin: unknown }) => {
      if (origin instanceof StudioOrigin) stackItem.meta.set('label', origin.label)
      const overflow = manager.undoStack.length - limit
      if (overflow > 0) manager.undoStack.splice(0, overflow)
    }
    manager.on('stack-item-added', recorded)
    manager.on('stack-item-updated', recorded)
    return manager
  }
}
