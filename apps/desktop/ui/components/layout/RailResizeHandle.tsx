import { useEffect, useRef, useState } from 'react';
import { beginRailResize, resolveActiveRailMax } from './beginRailResize.js';
import { RAIL_WIDTH, type RailSide } from './rail-width.js';

interface RailResizeHandleProps {
  side: RailSide;
  label: string;
  width: number;
  onResizeWidth: (width: number) => void;
}

function clampWidth(width: number, max: number): number {
  return Math.max(RAIL_WIDTH.min, Math.min(max, width));
}

export function RailResizeHandle({ side, label, width, onResizeWidth }: RailResizeHandleProps): React.JSX.Element {
  const direction = side === 'left' ? 1 : -1;
  const handleRef = useRef<HTMLDivElement>(null);
  const abortResizeRef = useRef<(() => void) | null>(null);
  const [, setViewportTick] = useState(0);

  useEffect(() => {
    const doc = handleRef.current?.ownerDocument ?? document;
    const view = doc.defaultView ?? window;
    const onResize = (): void => setViewportTick((tick) => tick + 1);
    view.addEventListener('resize', onResize);
    return () => {
      view.removeEventListener('resize', onResize);
      abortResizeRef.current?.();
      abortResizeRef.current = null;
    };
  }, []);

  const doc = handleRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined);
  const effectiveMax = doc ? resolveActiveRailMax(side, doc) : RAIL_WIDTH.max;
  const clampedNow = clampWidth(width, effectiveMax);

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={RAIL_WIDTH.min}
      aria-valuemax={Math.round(effectiveMax)}
      aria-valuenow={Math.round(clampedNow)}
      tabIndex={0}
      data-side={side}
      className="workspace-rail-resize absolute inset-y-0 z-20 w-2 cursor-col-resize"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        abortResizeRef.current?.();
        const ownerDoc = event.currentTarget.ownerDocument;
        const startX = event.clientX;
        const startWidth = event.currentTarget.parentElement?.getBoundingClientRect().width || clampedNow;
        abortResizeRef.current = beginRailResize({
          side,
          target: event.currentTarget,
          widthFor: (move) => clampWidth(
            startWidth + (move.clientX - startX) * direction,
            resolveActiveRailMax(side, ownerDoc),
          ),
          onCommit: (committed) => {
            abortResizeRef.current = null;
            onResizeWidth(committed);
          },
        });
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const step = event.key === 'ArrowRight' ? 8 : -8;
        const delta = step * direction;
        const max = resolveActiveRailMax(side, event.currentTarget.ownerDocument);
        const renderedWidth = event.currentTarget.parentElement?.getBoundingClientRect().width || 0;
        if (delta > 0 && ((renderedWidth > 0 && renderedWidth < width) || max < width)) {
          return;
        }
        const baseWidth = Math.min(width, max);
        const nextWidth = clampWidth(baseWidth + delta, max);
        if (nextWidth === width) return;
        onResizeWidth(nextWidth);
      }}
    />
  );
}
