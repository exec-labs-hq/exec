import type * as Y from "yjs";
import type { ProjectSession } from "./session";

export interface StudioHistoryState {
  revision: number;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

const events = [
  "stack-item-added",
  "stack-item-updated",
  "stack-item-popped",
  "stack-cleared",
] as const;

export class HostHistory {
  private readonly clients = new Map<
    string,
    { manager: Y.UndoManager; revision: number; changed: () => void }
  >();

  constructor(private readonly session: ProjectSession) {}

  state(clientId: string): StudioHistoryState {
    let entry = this.clients.get(clientId);
    if (!entry) {
      const origin = this.session.person(clientId);
      const manager = this.session.history.forActor(origin.actor, { clientId });
      const changed = () => {
        const current = this.clients.get(clientId);
        if (!current) return;
        current.revision++;
        this.session.event("history.changed", {
          clientId,
          history: this.state(clientId),
        });
      };
      entry = { manager, revision: 0, changed };
      this.clients.set(clientId, entry);
      for (const event of events) manager.on(event, changed);
    }
    const { manager, revision } = entry;
    const label = (stack: Y.UndoManager["undoStack"]) =>
      stack.length
        ? String(stack[stack.length - 1].meta.get("label") ?? "Edit canvas")
        : null;
    return {
      revision,
      canUndo: manager.undoStack.length > 0,
      canRedo: manager.redoStack.length > 0,
      undoLabel: label(manager.undoStack),
      redoLabel: label(manager.redoStack),
    };
  }

  boundary<T>(clientId: string, edit: () => T): T {
    this.state(clientId);
    const manager = this.clients.get(clientId)!.manager;
    manager.stopCapturing();
    try {
      return edit();
    } finally {
      manager.stopCapturing();
    }
  }

  detach(clientId: string) {
    const entry = this.clients.get(clientId);
    if (!entry) return;
    for (const event of events) entry.manager.off(event, entry.changed);
    this.clients.delete(clientId);
  }

  destroy() {
    for (const clientId of this.clients.keys()) this.detach(clientId);
  }
}
