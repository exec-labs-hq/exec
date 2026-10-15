import * as Y from 'yjs';
import type { Origin, ProjectBinding, ProjectDoc } from '@exec-studio/sync';

interface Options {
  project: ProjectDoc;
  binding: ProjectBinding;
  origin: Origin;
  isLive: () => boolean;
  admit: (update: Uint8Array, label: string) => boolean;
}

/** Local clock floors belong to one action, not to authoritative intake. */
export function createCommitRecorder(options: Options) {
  const { project, binding, origin } = options;
  const floors = new Map<number, number>();
  let detached = false;
  const capture = (transaction: Y.Transaction) => {
    if (detached || !transaction.local || transaction.origin !== origin) return;
    for (const [clientId, after] of transaction.afterState) {
      const before = transaction.beforeState.get(clientId) ?? 0;
      if (after > before && !floors.has(clientId)) floors.set(clientId, before);
    }
  };
  project.doc.on('afterTransaction', capture);

  return {
    commit(label: string): boolean {
      if (detached || !options.isLive()) return false;
      binding.flush();
      // Keep current remote clocks and lower only the locally pending clocks.
      // Official Yjs encoders include deletes and canceled provisional structs.
      const vector = Y.decodeStateVector(Y.encodeStateVector(project.doc));
      for (const [clientId, floor] of floors) vector.set(clientId, floor);
      const update = Y.encodeStateAsUpdate(project.doc, Y.encodeStateVector(vector));
      if (!options.admit(update, label)) return false;
      floors.clear();
      return true;
    },
    detach(): void {
      if (detached) return;
      detached = true;
      project.doc.off('afterTransaction', capture);
      floors.clear();
    },
  };
}
