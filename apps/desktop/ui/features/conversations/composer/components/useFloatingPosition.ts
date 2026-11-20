import { useLayoutEffect, useRef, useState } from 'react';

/** Height of the fixed top bar (see #drag-strip in console.css). */
const TOP_BAR_HEIGHT = 36;

export interface FloatingPositionOptions {
  enabled?: boolean;
  targetRef?: React.RefObject<HTMLElement | null>;
  preferredPlacement?: 'top' | 'bottom';
  margin?: number;
  offset?: number;
  maxAllowedHeight?: number;
  menuWidth?: number;
}

/**
 * Computes viewport-aware placement, max height, and horizontal alignment
 * for floating menus so they never overflow below the window, above the header,
 * or outside the viewport boundary.
 */
export function useFloatingPosition({
  enabled = true,
  targetRef,
  preferredPlacement = 'top',
  margin = 8,
  offset = 6,
  maxAllowedHeight = 320,
  menuWidth = 256,
}: FloatingPositionOptions = {}) {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const floatingRef = (targetRef as React.RefObject<HTMLDivElement | null> | undefined) ?? internalRef;
  const [placement, setPlacement] = useState<'top' | 'bottom'>(preferredPlacement);
  const [alignRight, setAlignRight] = useState(false);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (!enabled) return;
    const el = floatingRef.current;
    if (!el) return;
    const parent = el.parentElement;
    if (!parent) return;

    const update = () => {
      const parentRect = parent.getBoundingClientRect();
      const vh = window.innerHeight;
      const vw = window.innerWidth;

      const spaceBelow = Math.max(0, vh - parentRect.bottom - offset - margin);
      const spaceAbove = Math.max(0, parentRect.top - TOP_BAR_HEIGHT - offset - margin);

      // In synthetic test environments (happy-dom/jsdom) without a layout engine,
      // all rect dimensions are 0. Preserve preferred placement in that case.
      const isUnlaidOut = parentRect.width === 0 && parentRect.height === 0 && parentRect.top === 0 && parentRect.bottom === 0;
      let nextPlacement = preferredPlacement;
      if (!isUnlaidOut) {
        if (preferredPlacement === 'bottom') {
          if (spaceBelow < 220 && spaceAbove > spaceBelow) {
            nextPlacement = 'top';
          }
        } else {
          if (spaceAbove < 220 && spaceBelow > spaceAbove) {
            nextPlacement = 'bottom';
          }
        }
      }


      const availableHeight = nextPlacement === 'bottom' ? spaceBelow : spaceAbove;
      const calculatedMaxHeight = Math.min(maxAllowedHeight, Math.max(60, availableHeight));

      const width = el.offsetWidth || menuWidth;
      const overflowsRight = parentRect.left + width > vw - margin;
      const hasRoomToAlignRight = parentRect.right - width >= margin;
      const nextAlignRight = overflowsRight && hasRoomToAlignRight;

      setPlacement(nextPlacement);
      setMaxHeight(calculatedMaxHeight);
      setAlignRight(nextAlignRight);
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [enabled, floatingRef, preferredPlacement, margin, offset, maxAllowedHeight, menuWidth]);

  return { floatingRef, placement, alignRight, maxHeight };
}

