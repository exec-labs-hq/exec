import type { ReactNode } from 'react';

/** Scrolls a full Console page independently of the surrounding window. */
export function PageScreen({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="h-full min-h-0 overflow-auto bg-background">
      <div className="flex min-h-full flex-col pb-14 pt-10">{children}</div>
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  badge,
  subtitle,
  actions,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  badge?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}): React.JSX.Element {
  return (
    <header className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1">
        {eyebrow && (
          <div className="mb-1.5 flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
            {eyebrow}
          </div>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h1 className="truncate text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
            {title}
          </h1>
          {badge}
        </div>
        {subtitle && <p className="mt-1 text-[13px] text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}
