import React, { useEffect, useState } from 'react';
import type { ComputerCursorState } from '../model/types.js';

interface ComputerCursorOverlayProps {
  cursor: ComputerCursorState;
  containerWidth: number;
  containerHeight: number;
}

export function ComputerCursorOverlay({
  cursor,
  containerWidth,
  containerHeight,
}: ComputerCursorOverlayProps): React.JSX.Element | null {
  const [clickCount, setClickCount] = useState(0);

  // Trigger ripple animation on each click
  useEffect(() => {
    if (cursor.action === 'click') {
      setClickCount((c) => c + 1);
    }
  }, [cursor.action, cursor.lastActionTimestamp]);

  if (!cursor.active && cursor.x === 0 && cursor.y === 0) {
    return null;
  }

  // Convert normalized percentage (0-100) or pixel coordinates to container px
  const posX = Math.max(0, Math.min(containerWidth, (cursor.x / 100) * containerWidth));
  const posY = Math.max(0, Math.min(containerHeight, (cursor.y / 100) * containerHeight));

  const isClicking = cursor.action === 'click';
  const isTyping = cursor.action === 'type' && Boolean(cursor.text);

  return (
    <div
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
      aria-hidden="true"
    >
      <div
        className="absolute top-0 left-0 transition-transform duration-[140ms] ease-[cubic-bezier(0.2,0.8,0.2,1)]"
        style={{
          transform: `translate3d(${posX}px, ${posY}px, 0)`,
          willChange: 'transform',
        }}
      >
        {/* Subtle click indicator */}
        {isClicking && (
          <span
            key={clickCount}
            className="absolute -top-1.5 -left-1.5 size-4 animate-ping rounded-full border border-primary/50 bg-primary/10 opacity-70"
          />
        )}

        {/* Sleek Modern Vector Cursor */}
        <div className="relative">
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            className="drop-shadow-xs"
          >
            <path
              d="M1 1L6 14.5L8.5 9L14 6.5L1 1Z"
              className="fill-foreground stroke-background"
              strokeWidth="1.25"
              strokeLinejoin="round"
            />
          </svg>

          {/* Active Controller Pill Badge */}
          <div className="absolute top-3.5 left-2 flex items-center gap-1.5 rounded-full border border-border/60 bg-card/95 px-2 py-0.5 text-[10px] font-medium text-foreground shadow-panel backdrop-blur-md whitespace-nowrap">
            <span className="size-1.5 rounded-full bg-primary" />
            <span className="tracking-tight select-none">
              {cursor.agentName || 'Agent'}
            </span>
          </div>

          {/* Typing bubble */}
          {isTyping && (
            <div className="absolute -top-6 left-3 max-w-[200px] truncate rounded-card border border-border/60 bg-card/95 px-2 py-0.5 text-[10px] text-muted-foreground shadow-panel backdrop-blur-md">
              <span className="text-foreground">{cursor.text}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
