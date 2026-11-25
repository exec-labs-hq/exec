export interface PendingInspectorEditHandle {
  readonly flush: () => void;
  readonly cancel: () => void;
}

const activeHandles = new Set<PendingInspectorEditHandle>();

export function registerPendingInspectorEdit(handle: PendingInspectorEditHandle): () => void {
  activeHandles.add(handle);
  return () => {
    activeHandles.delete(handle);
  };
}

export function flushPendingInspectorEdits(): void {
  for (const handle of [...activeHandles]) {
    handle.flush();
  }
}

export function cancelPendingInspectorEdits(): void {
  for (const handle of [...activeHandles]) {
    handle.cancel();
  }
}
