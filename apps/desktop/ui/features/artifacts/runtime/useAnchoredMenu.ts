import { useCallback, useRef, useState } from 'react';

/**
 * Open/closed state for a `PopoverMenu` anchored under its trigger button.
 * The menu ignores presses on its own trigger, so `toggle` is what closes it again.
 */
export function useAnchoredMenu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState<{ x: number; y: number } | null>(null);
  const toggle = useCallback(() => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    setTarget((open) => (open ? null : { x: rect.left, y: rect.bottom + 4 }));
  }, []);
  const close = useCallback(() => setTarget(null), []);
  return { trigger, target, toggle, close };
}
