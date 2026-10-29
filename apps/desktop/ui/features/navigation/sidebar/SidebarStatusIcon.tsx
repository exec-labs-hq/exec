import { Tooltip } from '@astryxdesign/core/Tooltip';

import type { WorktreeStatus, WorktreeStatusState } from './model/worktree-icon.js';

interface SidebarStatusIconProps {
  status: WorktreeStatus;
  focusable?: boolean;
}

const SVG = {
  viewBox: '0 0 16 16',
  fill: 'none',
  shapeRendering: 'geometricPrecision',
  'aria-hidden': true,
} as const;

/** One vector glyph per state, drawn on a 16px grid so rotation never jitters. */
function Glyph({ state }: { state: WorktreeStatusState }): React.JSX.Element {
  switch (state) {
    case 'working':
      return (
        <svg {...SVG} className="size-3.5 animate-spin text-icon-muted">
          <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.35" />
          <path d="M13.75 8a5.75 5.75 0 0 0-5.75-5.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'needs_you':
      return (
        <svg {...SVG} className="size-3.5 shrink-0 text-warning">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8 4.75v3.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="11.25" r="1" fill="currentColor" />
        </svg>
      );
    case 'failed':
      return (
        <svg {...SVG} className="size-3.5 shrink-0 text-icon-muted">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
          <path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'paused':
      return (
        <svg {...SVG} className="size-3.5 shrink-0 text-icon-muted">
          <path d="M5.75 4.75v6.5M10.25 4.75v6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'idle':
      return (
        <svg {...SVG} className="size-3.5 shrink-0 text-icon-muted">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
  }
}

/**
 * Fixed design by @abd (design owner). Please check with him before changing.
 * The tooltip is the state word only; the counts stay in the accessible label.
 */
export function SidebarStatusIcon({ status, focusable = true }: SidebarStatusIconProps): React.JSX.Element {
  const description = status.detail ? `${status.label}. ${status.detail}` : status.label;
  const indicator = (
    <span
      tabIndex={focusable ? 0 : undefined}
      role="status"
      aria-label={description}
      title={focusable ? undefined : description}
      className="inline-flex cursor-default items-center justify-center rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <Glyph state={status.state} />
      {!focusable && <span className="sr-only">{description}</span>}
    </span>
  );

  // A row button supplies keyboard focus and the accessible status text.
  if (!focusable) return indicator;

  return (
    <Tooltip content={status.label} hasHoverIndication={false}>
      {indicator}
    </Tooltip>
  );
}
