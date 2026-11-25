import { useLayoutEffect, useRef, useState } from 'react';

export interface ComposerClearance {
  height: number;
  gap: number;
}

/** Measures a docked composer so its scroll surface can clear it exactly. */
export function useComposerClearance(active = true, taskId?: string | null): {
  composerDockRef: React.RefObject<HTMLDivElement | null>;
  composerClearance: ComposerClearance;
} {
  const composerDockRef = useRef<HTMLDivElement>(null);
  const [composerClearance, setComposerClearance] = useState<ComposerClearance>({ height: 0, gap: 0 });

  useLayoutEffect(() => {
    const dock = composerDockRef.current;
    if (!dock || !active) {
      setComposerClearance((current) => current.height === 0 && current.gap === 0
        ? current
        : { height: 0, gap: 0 });
      return;
    }

    const measure = (): void => {
      const rootStyles = getComputedStyle(document.documentElement);
      const gapRem = Number.parseFloat(rootStyles.getPropertyValue('--docked-composer-gap'));
      const rootFontSize = Number.parseFloat(rootStyles.fontSize);
      const next = {
        height: Math.ceil(dock.getBoundingClientRect().height),
        gap: Number.isFinite(gapRem * rootFontSize) ? gapRem * rootFontSize : 0,
      };
      setComposerClearance((current) => current.height === next.height && current.gap === next.gap
        ? current
        : next);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [active, taskId]);

  return { composerDockRef, composerClearance };
}
