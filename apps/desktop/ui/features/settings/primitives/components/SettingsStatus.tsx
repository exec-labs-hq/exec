import { Icon } from '@astryxdesign/core/Icon';
import type { IconType } from '@astryxdesign/core/Icon';

/** Tone of a read-only state, mapped to semantic colour tokens. */
export type SettingsStatusTone = 'success' | 'attention' | 'neutral' | 'danger';

const STATUS_TONE: Readonly<Record<SettingsStatusTone, string>> = {
  success: 'bg-success/12 text-success border border-success/20 dark:bg-success/20 dark:border-success/30 dark:text-success',
  attention: 'bg-act/12 text-act border border-act/20 dark:bg-act/20 dark:border-act/30 dark:text-act',
  neutral: 'bg-muted/70 text-muted-foreground border border-border/50 dark:bg-muted/40 dark:border-border/40',
  danger: 'bg-danger/12 text-danger border border-danger/20 dark:bg-danger/20 dark:border-danger/30 dark:text-danger',
};

/** A short, non-interactive state. Verbs stay in SettingsButton. */
export function SettingsStatus({
  label,
  tone,
  icon,
}: {
  label: string;
  tone: SettingsStatusTone;
  icon?: IconType;
}): React.JSX.Element {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-pill px-2.5 py-0.5 type-hint font-medium normal-case tracking-normal select-none transition-colors ${STATUS_TONE[tone]}`}
    >
      {icon && <Icon icon={icon} size="xsm" color="inherit" />}
      {label}
    </span>
  );
}

/** Short read-only facts, such as supported capabilities for one agent. */
export function SettingsTokenList({ items }: { items: readonly string[] }): React.JSX.Element {
  return (
    <div className="flex flex-wrap gap-1 px-3.5 py-3">
      {items.map((item) => (
        <span key={item} className="rounded-pill bg-muted px-1.5 py-0.5 type-hint normal-case tracking-normal text-muted-foreground">
          {item}
        </span>
      ))}
    </div>
  );
}
