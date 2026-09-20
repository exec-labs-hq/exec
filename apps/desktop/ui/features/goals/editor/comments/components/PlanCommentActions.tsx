import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { JumpToAnchorGlyph } from '../../../../../components/icons/index.js';

/** Quiet icon action that stays keyboard reachable while the thread actions are visually hidden. */
export function IconAction({
  glyph,
  isDisabled,
  label,
  onClick,
}: {
  glyph: typeof JumpToAnchorGlyph;
  isDisabled?: boolean;
  label: string;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <button
        type="button"
        aria-label={label}
        disabled={isDisabled}
        onClick={onClick}
        className={
          'grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground '
          + 'transition-[color,background-color,opacity] duration-(--duration-fast) '
          + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 '
          + 'disabled:opacity-40 enabled:hover:bg-muted enabled:hover:text-foreground'
        }
      >
        <Icon icon={glyph} size="xsm" color="inherit" />
      </button>
    </Tooltip>
  );
}

/** A text action in the expanded thread. */
export function TextAction({
  isDisabled,
  label,
  onClick,
  tooltip,
}: {
  isDisabled?: boolean;
  label: string;
  onClick: () => void;
  tooltip?: string;
}): React.JSX.Element {
  const button = (
    <button
      type="button"
      disabled={isDisabled}
      onClick={onClick}
      className={
        'flex h-6 shrink-0 items-center rounded-sm px-1.5 type-micro font-medium text-muted-foreground '
        + 'transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 '
        + 'enabled:hover:bg-muted enabled:hover:text-foreground disabled:opacity-40'
      }
    >
      {label}
    </button>
  );
  return tooltip ? <Tooltip content={tooltip} hasHoverIndication={false}>{button}</Tooltip> : button;
}
