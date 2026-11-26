export interface PointerDragCallbacks {
  readonly pointerId?: number;
  readonly onMove: (event: PointerEvent) => void;
  readonly onEnd: (committed: boolean, event?: PointerEvent) => void;
}

/**
 * Attaches an active pointer drag session (`pointermove`, `pointerup`, `pointercancel`,
 * `Escape`, and window `blur`) to the exact `ownerDocument` / `defaultView` captured at
 * drag start so multi-window popouts and unmounts never leak listeners (Law 3).
 */
export function attachOwnerPointerDrag(
  ownerDoc: Document | null | undefined,
  callbacks: PointerDragCallbacks,
): () => void {
  if (!ownerDoc) return () => {};
  const ownerWin = ownerDoc.defaultView;
  let active = true;

  const finish = (committed: boolean, event?: PointerEvent) => {
    if (!active) return;
    active = false;
    ownerDoc.removeEventListener('pointermove', handleMove);
    ownerDoc.removeEventListener('pointerup', handleUp);
    ownerDoc.removeEventListener('pointercancel', handlePointerCancel);
    ownerDoc.removeEventListener('keydown', handleKey);
    ownerWin?.removeEventListener('blur', handleCancel);
    callbacks.onEnd(committed, event);
  };

  const ownsPointer = (event: PointerEvent) => callbacks.pointerId === undefined || event.pointerId === callbacks.pointerId;
  const handleMove = (event: PointerEvent) => {
    if (!ownsPointer(event)) return;
    if ((event.buttons & 1) === 0) {
      finish(true, event);
      return;
    }
    callbacks.onMove(event);
  };
  const handleUp = (event: PointerEvent) => { if (ownsPointer(event)) finish(true, event); };
  const handlePointerCancel = (event: PointerEvent) => { if (ownsPointer(event)) finish(false); };
  const handleCancel = () => finish(false);
  const handleKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    }
  };

  ownerDoc.addEventListener('pointermove', handleMove);
  ownerDoc.addEventListener('pointerup', handleUp);
  ownerDoc.addEventListener('pointercancel', handlePointerCancel);
  ownerDoc.addEventListener('keydown', handleKey);
  ownerWin?.addEventListener('blur', handleCancel);
  return () => finish(false);
}
