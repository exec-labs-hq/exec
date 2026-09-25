import React, { useEffect, useState } from 'react';
import type { ComputerCursorState, ComputerDisplayMetrics } from '../model/types.js';

interface ComputerCursorOverlayProps {
  cursor: ComputerCursorState;
  containerWidth: number;
  containerHeight: number;
  display: ComputerDisplayMetrics;
}

/**
 * The agent's pointer, drawn over the mirrored display.
 *
 * Coordinates arrive in display points. The mirror renders with
 * `object-contain`, so the pointer maps through the same letterboxed rect the
 * frame occupies. It stays hidden until the agent acts, and its label is
 * only the agent's name.
 */
export function ComputerCursorOverlay({
  cursor,
  containerWidth,
  containerHeight,
  display,
}: ComputerCursorOverlayProps): React.JSX.Element | null {
  const [clickCount, setClickCount] = useState(0);

  useEffect(() => {
    if (cursor.action === 'click') setClickCount((count) => count + 1);
  }, [cursor.action, cursor.lastActionTimestamp]);

  if (!cursor.active || containerWidth === 0 || containerHeight === 0) return null;

  const scale = Math.min(containerWidth / display.displayWidth, containerHeight / display.displayHeight);
  const left = (containerWidth - display.displayWidth * scale) / 2 + cursor.x * scale;
  const top = (containerHeight - display.displayHeight * scale) / 2 + cursor.y * scale;

  return (
    <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden" aria-hidden="true">
      <div
        className="absolute top-0 left-0 transition-transform duration-(--duration-dock) ease-(--ease-emphasized)"
        style={{ transform: `translate3d(${left}px, ${top}px, 0)`, willChange: 'transform' }}
      >
        {cursor.action === 'click' && (
          <span key={clickCount} className="absolute -top-2.5 -left-2.5 size-5 animate-ping rounded-pill border border-white/80" />
        )}
        {/* macOS-style tailless arrowhead: black with a white edge, legible on any content. */}
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="relative -top-0.5 -left-0.5">
          <path
            d="M2 2l12 4.6-5.2 1.7L7 13.6 2 2z"
            className="fill-black stroke-white"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
        <span className="absolute top-3 left-3 rounded-pill bg-black/70 px-2 text-[11px] leading-5 font-medium tracking-tight whitespace-nowrap text-white shadow-panel ring-1 ring-white/15 backdrop-blur-md select-none">
          {cursor.agentName || 'Agent'}
        </span>
      </div>
    </div>
  );
}
