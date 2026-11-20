import type { ProjectDoc } from './project-doc'

export interface Origin {
  actor: string
  runId?: string
  label: string
  clientId?: string
  drawingPageId?: string
  drawingTitle?: boolean
}

/** A class lets Yjs track all explicit origins without retaining every transaction object. */
export class StudioOrigin implements Origin {
  readonly actor: string
  readonly runId?: string
  readonly label: string
  readonly clientId?: string
  readonly drawingPageId?: string
  readonly drawingTitle?: boolean

  constructor(origin: Origin) {
    if (!/^(person|agent|system):\S+$/.test(origin.actor) || !origin.label) {
      throw new Error('An origin requires a namespaced actor and label')
    }
    this.actor = origin.actor
    this.runId = origin.runId
    this.label = origin.label
    this.clientId = origin.clientId
    Object.defineProperty(this, 'drawingPageId', { value: origin.drawingPageId })
    Object.defineProperty(this, 'drawingTitle', { value: origin.drawingTitle })
    Object.freeze(this)
  }
}

export function createOrigin(origin: Origin): Origin {
  return origin instanceof StudioOrigin ? origin : new StudioOrigin(origin)
}

export function transact<T>(project: ProjectDoc, origin: Origin, fn: () => T): T {
  return project.doc.transact(fn, createOrigin(origin))
}
