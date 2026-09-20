import { useEffect, useRef, useState } from 'react';

import type { HarnessModelPickerKind } from '../../../../conversations/composer/public.js';

/** Owns the transient model-picker state and closes it when focus leaves the selector. */
export function usePlanComposerPicker() {
  const [picker, setPicker] = useState<HarnessModelPickerKind | null>(null);
  const selectorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!picker) return;
    const closeWhenOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !selectorRef.current?.contains(event.target)) setPicker(null);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPicker(null);
    };
    document.addEventListener('pointerdown', closeWhenOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeWhenOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [picker]);

  return { picker, selectorRef, setPicker };
}
