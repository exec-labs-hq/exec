import { Tooltip } from '@astryxdesign/core/Tooltip';

export type WorktreeStatusState = 'working' | 'attention' | 'parked' | 'queued' | 'ready';

export interface WorktreeStatus {
  state: WorktreeStatusState;
  label: string;
}

interface SidebarStatusIconProps {
  status: WorktreeStatus;
  focusable?: boolean;
}

/**
 * Fixed design by @abd (design owner). Please check with him before changing.
 * Renders an ultra-smooth, subpixel-precise vector icon for the status indicator.
 * Avoids scaled 24x24 rasters/strokes that look pixelated or jitter when rotated.
 */
export function SidebarStatusIcon({ status, focusable = true }: SidebarStatusIconProps): React.JSX.Element {
  const icon = (() => {
    switch (status.state) {
      case 'working':
        return (
          <svg
            className="size-3.5 animate-spin text-icon-muted"
            viewBox="0 0 16 16"
            fill="none"
            shapeRendering="geometricPrecision"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="2" strokeOpacity="0.35" />
            <path
              d="M13.75 8a5.75 5.75 0 0 0-5.75-5.75"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        );
      case 'attention':
        return (
          <svg
            className="size-3.5 shrink-0 text-warning"
            viewBox="0 0 16 16"
            fill="none"
            shapeRendering="geometricPrecision"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" />
            <path d="M8 4.75v3.75" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <circle cx="8" cy="11.25" r="1" fill="currentColor" />
          </svg>
        );
      case 'parked':
        return (
          <svg
            className="size-3.5 shrink-0 text-icon-muted"
            viewBox="0 0 16 16"
            fill="none"
            shapeRendering="geometricPrecision"
            aria-hidden="true"
          >
            <path d="M5.75 4.75v6.5M10.25 4.75v6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        );
      case 'queued':
        return (
          <svg
            className="size-3.5 shrink-0 text-icon-muted"
            viewBox="0 0 16 16"
            fill="none"
            shapeRendering="geometricPrecision"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" />
            <path d="M8 4.75V8l2.25 1.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        );
      case 'ready':
      default:
        return (
          <svg
            className="size-3.5 shrink-0 text-icon-muted"
            viewBox="0 0 16 16"
            fill="none"
            shapeRendering="geometricPrecision"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.75" />
            <path
              d="M5.25 8.25l2 2 3.75-4"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        );
    }
  })();

  const indicator = (
    <span
      tabIndex={focusable ? 0 : undefined}
      role="status"
      aria-label={status.label}
      title={focusable ? undefined : status.label}
      className="inline-flex cursor-default items-center justify-center rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {icon}
      {!focusable && <span className="sr-only">{status.label}</span>}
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
