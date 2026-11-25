import type { MouseEvent, MouseEventHandler, ReactNode } from 'react';
import { useWindowDragInteractions } from './useWindowDragInteractions.js';

export interface TopChromeRowProps {
  as?: 'div' | 'header';
  ariaLabel?: string;
  /** True when the row starts at the window's left edge and must clear collapsed traffic lights. */
  leading?: boolean;
  /** Extra leading class name kept for selector compatibility. */
  leadingClassName?: string;
  /** Drops the bottom hairline (e.g. when a workspace tab strip has zero tabs). */
  unbordered?: boolean;
  className?: string;
  children: ReactNode;
  onMouseDown?: MouseEventHandler<HTMLElement>;
  onDoubleClick?: MouseEventHandler<HTMLElement>;
}

/**
 * Shared 36px top chrome row (`h-9`) with optional bottom hairline, collapsed
 * traffic-light clearance (`top-chrome-leading`), and macOS window drag/zoom.
 */
export function TopChromeRow({
  as: Tag = 'div',
  ariaLabel,
  leading = false,
  leadingClassName,
  unbordered = false,
  className = '',
  children,
  onMouseDown,
  onDoubleClick,
}: TopChromeRowProps): React.JSX.Element {
  const { handleMouseDown, handleDoubleClick } = useWindowDragInteractions();
  const leadingClasses = leading
    ? `top-chrome-leading ${leadingClassName ? `${leadingClassName} ` : ''}`
    : '';
  const borderClasses = unbordered ? '' : 'border-b border-border ';

  return (
    <Tag
      aria-label={ariaLabel}
      className={`flex h-9 min-w-0 shrink-0 ${leadingClasses}${borderClasses}${className}`}
      onMouseDown={(event: MouseEvent<HTMLElement>) => {
        if (onMouseDown) onMouseDown(event);
        else handleMouseDown(event);
      }}
      onDoubleClick={(event: MouseEvent<HTMLElement>) => {
        if (onDoubleClick) onDoubleClick(event);
        else handleDoubleClick(event);
      }}
    >
      {children}
    </Tag>
  );
}
