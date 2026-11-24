import { useLayoutEffect, useRef } from 'react';

import type { OpenMenu } from '../runtime/useCompanionMenu.js';

export interface VoiceMenuSlotProps {
  open: OpenMenu;
  /** Which edge of the pill the menu lines up with: the places from the left, the rest from the right. */
  align: 'start' | 'end';
  /** The menu's own height in points, whenever it is first known or changes. */
  onMeasure: (height: number) => void;
  children: React.ReactNode;
}

/**
 * Where a menu hangs from the pill. It is always mounted while a menu is open, first out of sight so
 * its height can be measured and the window made tall enough, then shown; it fades on close.
 * Position is relative to the pill, so the menu never depends on how tall the window is.
 */
export function VoiceMenuSlot({ open, align, onMeasure, children }: VoiceMenuSlotProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onMeasure);
  latest.current = onMeasure;
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    // Layout height, not the drawn one: the entrance scales the menu, and that must not be mistaken for a change of size.
    const report = (): void => latest.current(element.offsetHeight);
    // Measured again whenever it is made unready: a menu reopened over a shrinking window has the same
    // size, so the observer stays silent, and without this it would stay out of sight for good.
    report();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open.kind, open.ready]);
  const above = open.side !== 'below';
  return (
    <div
      ref={ref}
      data-companion-menu
      data-side={above ? 'above' : 'below'}
      data-closing={open.closing ? 'true' : 'false'}
      // Background WebKit clocks may pause. Opening controls must not wait for an opacity transition.
      style={{ transitionProperty: open.closing ? undefined : 'none' }}
      className={`absolute z-10 w-max max-w-full [&>*]:max-w-full ${above ? 'bottom-full mb-1' : 'top-full mt-1'} ${align === 'start' ? 'left-0' : 'right-0'} ${open.ready ? 'menu-pop' : 'menu-rest pointer-events-none invisible'}`}
    >
      {children}
    </div>
  );
}
