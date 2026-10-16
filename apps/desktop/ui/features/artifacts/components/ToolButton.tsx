import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { Ref } from 'react';

interface ToolButtonProps {
  label: string;
  children: React.ReactNode;
  onClick?: () => void;
  pressed?: boolean;
  disabled?: boolean;
  /** Menu triggers set this so assistive tech announces the popup. */
  hasMenu?: boolean;
  expanded?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** A quiet icon button for the artifact toolbar; the same footprint and states as `IconAction`, with a toggle state. */
export function ToolButton({
  label,
  children,
  onClick,
  pressed,
  disabled = false,
  hasMenu = false,
  expanded,
  ref,
}: ToolButtonProps): React.JSX.Element {
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        aria-haspopup={hasMenu ? 'menu' : undefined}
        aria-expanded={hasMenu ? expanded : undefined}
        disabled={disabled}
        onClick={onClick}
        className={`flex size-7 shrink-0 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40 ${
          pressed ? 'bg-muted text-foreground' : 'text-muted-foreground interactive-surface hover:text-foreground'
        }`}
      >
        {children}
      </button>
    </Tooltip>
  );
}
