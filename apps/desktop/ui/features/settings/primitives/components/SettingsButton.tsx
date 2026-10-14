import { Icon } from '@astryxdesign/core/Icon';
import type { IconType } from '@astryxdesign/core/Icon';

import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';

/** Visual weight of an action, not its semantics. */
export type SettingsButtonVariant = 'secondary' | 'primary' | 'quiet' | 'danger';

const BUTTON_BASE =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm px-2.5 type-button transition-colors '
  + 'duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring '
  + 'disabled:cursor-not-allowed disabled:text-muted-foreground';

const BUTTON_VARIANT: Readonly<Record<SettingsButtonVariant, string>> = {
  secondary: 'border border-border bg-card text-foreground interactive-surface hover:border-border-strong',
  primary: 'border border-primary/50 bg-primary text-primary-foreground hover:opacity-90 disabled:bg-muted',
  quiet: 'border border-border bg-card/40 text-muted-foreground interactive-surface hover:text-foreground hover:border-border-strong',
  danger: 'border border-border bg-card text-danger interactive-surface hover:border-destructive/60',
};

/** One compact Settings action with a visible pending state. */
export function SettingsButton({
  label,
  onClick,
  variant = 'secondary',
  disabled = false,
  busy = false,
  busyLabel,
  icon,
  ariaLabel,
}: {
  label: string;
  onClick: () => void;
  variant?: SettingsButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
  icon?: IconType;
  ariaLabel?: string;
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
      className={`${BUTTON_BASE} ${BUTTON_VARIANT[variant]}`}
    >
      {icon && <Icon icon={icon} size="xsm" color="inherit" />}
      {busy ? (
        <LoadingIndicator label={busyLabel ?? label} shade="inherit" labelClassName="truncate" />
      ) : label}
    </button>
  );
}
