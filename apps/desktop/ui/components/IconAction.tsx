import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

/**
 * A small square icon button: the quiet per-row or per-pane action (open,
 * close, reveal). Its tooltip repeats the accessible label; turn it off for
 * an icon everyone already reads, such as close.
 */
export type IconActionSize = 'default' | 'compact';
export type IconActionTone = 'default' | 'danger' | 'active' | 'primary';

const SIZE_CLASSES: Record<IconActionSize, string> = {
  default: 'h-7 w-7 rounded-sm',
  compact: 'size-6 rounded-compact-control',
};

const TONE_CLASSES: Record<IconActionTone, string> = {
  default: 'text-muted-foreground interactive-surface hover:text-foreground',
  danger: 'text-muted-foreground interactive-surface hover:text-danger',
  active: 'bg-muted text-foreground',
  primary: 'bg-primary text-primary-foreground hover:bg-primary/90',
};

export function IconAction({
  label,
  icon,
  onClick,
  disabled = false,
  hasTooltip = true,
  tooltip,
  size = 'default',
  tone = 'default',
  ariaPressed,
  ariaExpanded,
  ariaHasPopup,
  testId,
  buttonRef,
  className = '',
}: {
  label: string;
  icon: IconType;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  hasTooltip?: boolean;
  tooltip?: string;
  size?: IconActionSize;
  tone?: IconActionTone;
  ariaPressed?: boolean;
  ariaExpanded?: boolean;
  ariaHasPopup?: 'menu' | 'dialog' | boolean;
  testId?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
  className?: string;
}): React.JSX.Element {
  const button = (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      aria-pressed={ariaPressed}
      aria-expanded={ariaExpanded}
      aria-haspopup={ariaHasPopup}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className={`flex shrink-0 cursor-pointer items-center justify-center transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:pointer-events-none disabled:cursor-default disabled:opacity-50 ${SIZE_CLASSES[size]} ${TONE_CLASSES[tone]} ${className}`.trim()}
    >
      <Icon icon={icon} size="xsm" color="inherit" />
    </button>
  );
  const showTooltip = hasTooltip && !disabled;
  return showTooltip ? <Tooltip content={tooltip ?? label} hasHoverIndication={false}>{button}</Tooltip> : button;
}
