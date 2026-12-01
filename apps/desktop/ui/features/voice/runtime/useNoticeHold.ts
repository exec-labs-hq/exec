import { useCallback, useEffect, useRef, type FocusEvent, type KeyboardEvent } from 'react';

export interface NoticeHoldBindings {
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onFocusCapture: () => void;
  onBlurCapture: (event: FocusEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

/**
 * A notice that times itself out must not do so under someone who is reading it or reaching for its
 * button. Pointer presence and keyboard focus each hold it; it is held while either is inside.
 * `onHeldChange` fires only when the combined state changes, and always releases on unmount or when
 * the notice stops being active, so a hold can never outlive its notice. Escape dismisses at once.
 */
export function useNoticeHold(
  active: boolean,
  onHeldChange: (held: boolean) => void,
  onEscape?: () => void,
): NoticeHoldBindings {
  const pointer = useRef(false);
  const focus = useRef(false);
  const held = useRef(false);
  const latest = useRef({ onHeldChange, onEscape });
  latest.current = { onHeldChange, onEscape };

  const sync = useCallback((): void => {
    const next = pointer.current || focus.current;
    if (next === held.current) return;
    held.current = next;
    latest.current.onHeldChange(next);
  }, []);

  useEffect(() => {
    if (active) return undefined;
    pointer.current = false;
    focus.current = false;
    sync();
    return undefined;
  }, [active, sync]);
  useEffect(() => () => {
    pointer.current = false;
    focus.current = false;
    sync();
  }, [sync]);

  return {
    onMouseEnter: () => { pointer.current = true; sync(); },
    onMouseLeave: () => { pointer.current = false; sync(); },
    onFocusCapture: () => { focus.current = true; sync(); },
    onBlurCapture: (event) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      focus.current = false;
      sync();
    },
    onKeyDown: (event) => {
      if (event.key !== 'Escape' || !latest.current.onEscape) return;
      event.stopPropagation();
      latest.current.onEscape();
    },
  };
}
