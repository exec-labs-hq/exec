import { Icon } from '@astryxdesign/core/Icon';
import type { IconType } from '@astryxdesign/core/Icon';

/** The top of a Settings pane. */
export function SettingsHeader({
  id,
  title,
  description,
  icon,
  leading,
  actions,
}: {
  id?: string;
  title: string;
  description: string;
  icon?: IconType;
  leading?: React.ReactNode;
  actions?: React.ReactNode;
}): React.JSX.Element {
  return (
    <header className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-2.5">
        {(icon || leading) && (
          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted text-icon-secondary">
            {icon ? <Icon icon={icon} size="sm" color="inherit" /> : leading}
          </span>
        )}
        <div className="min-w-0">
          <h1 {...(id ? { id } : {})} className="type-display text-foreground">{title}</h1>
          <p className="mt-1 max-w-[560px] type-caption text-muted-foreground">{description}</p>
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </header>
  );
}

/** A labelled band of compact Settings rows. */
export function SettingsGroup({
  title,
  note,
  children,
  labelledBy,
  action,
}: {
  title?: string;
  note?: string;
  children: React.ReactNode;
  labelledBy?: string;
  action?: React.ReactNode;
}): React.JSX.Element {
  const labelId = title && labelledBy ? labelledBy : undefined;
  return (
    <section className="mt-6" {...(labelId ? { 'aria-labelledby': labelId } : {})}>
      {(title || note || action) && (
        <div className="mb-2 flex items-baseline justify-between gap-3 px-1">
          {title && <h2 {...(labelId ? { id: labelId } : {})} className="type-hint normal-case tracking-normal text-muted-foreground">{title}</h2>}
          {note && <span className="type-hint normal-case tracking-normal text-muted-foreground">{note}</span>}
          {action && <span className="shrink-0">{action}</span>}
        </div>
      )}
      <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
        {children}
      </div>
    </section>
  );
}
