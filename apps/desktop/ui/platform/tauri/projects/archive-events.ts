type ArchiveKind = 'project' | 'task';
const RESTORED_EVENT = 'exec:archive-restored';

/** Renderer-local invalidation after the native restore has fully settled. */
export function notifyArchiveRestored(kind: ArchiveKind): void {
  window.dispatchEvent(new CustomEvent(RESTORED_EVENT, { detail: kind }));
}

export function onArchiveRestored(listener: (kind: ArchiveKind) => void): () => void {
  const handle = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    if (event.detail === 'project' || event.detail === 'task') listener(event.detail);
  };
  window.addEventListener(RESTORED_EVENT, handle);
  return () => window.removeEventListener(RESTORED_EVENT, handle);
}
