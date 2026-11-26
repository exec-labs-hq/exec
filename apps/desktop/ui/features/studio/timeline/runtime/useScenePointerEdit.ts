import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { attachOwnerPointerDrag } from './pointer-drag.js';

/** Drag a temporary value and publish one edit on pointer release. */
export function useScenePointerEdit<T>(enabled: boolean) {
  const cleanup = useRef<(() => void) | null>(null);
  const [preview, setPreview] = useState<T | null>(null);

  useEffect(() => () => cleanup.current?.(), [enabled]);
  const start = (
    event: ReactPointerEvent<HTMLElement>,
    update: (dx: number, dy: number) => T,
    commit: (value: T) => void,
  ) => {
    if (!enabled || event.button !== 0 || !event.isPrimary) return;
    cleanup.current?.();
    const { clientX, clientY, pointerId, currentTarget } = event;
    let latest: T | undefined;
    cleanup.current = attachOwnerPointerDrag(currentTarget.ownerDocument, {
      onMove: (move) => {
        if (move.pointerId !== pointerId) return;
        const dx = move.clientX - clientX;
        const dy = move.clientY - clientY;
        if (latest === undefined && Math.hypot(dx, dy) < 3) return;
        latest = update(dx, dy);
        setPreview(latest);
      },
      onEnd: (committed) => {
        cleanup.current = null;
        setPreview(null);
        if (committed && latest !== undefined) commit(latest);
      },
    });
  };
  return { preview, start };
}
