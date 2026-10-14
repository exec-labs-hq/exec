import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

/**
 * A small square icon button: the quiet per-row or per-pane action (open,
 * close, reveal). Its tooltip repeats the accessible label; turn it off for
 * an icon everyone already reads, such as close.
 */
export function IconAction({
  label,
  icon,
  onClick,
  disabled = false,
  hasTooltip = true,
}: {
  label: string;
  icon: IconType;
  onClick: () => void;
  disabled?: boolean;
  hasTooltip?: boolean;
}): React.JSX.Element {
  const button = (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:cursor-default disabled:opacity-50"
    >
      <Icon icon={icon} size="xsm" color="inherit" />
    </button>
  );
  return hasTooltip ? <Tooltip content={label} hasHoverIndication={false}>{button}</Tooltip> : button;
}
