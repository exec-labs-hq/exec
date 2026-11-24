import type { ReactNode } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';

/** The grouped surface shared with Settings and Source Control: rows run edge to edge, joined by hairlines. */
export const LOOP_CARD = 'overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline';

/** A labelled, bordered group. `children` are rows (or one block) and fill the card edge to edge. */
export function LoopCardGroup({
  title,
  note,
  action,
  children,
}: {
  title: string;
  note?: string;
  action?: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <section aria-label={title}>
      <div className="mb-2 flex min-h-7 items-center justify-between gap-3 px-1">
        <h2 className="type-hint normal-case tracking-normal text-muted-foreground">{title}</h2>
        {note && <span className="type-hint normal-case tracking-normal text-muted-foreground">{note}</span>}
        {action && <span className="shrink-0">{action}</span>}
      </div>
      <div className={`${LOOP_CARD} divide-rows`}>{children}</div>
    </section>
  );
}

/** A small read-only fact on a row, such as a duration or trigger. */
export function LoopMetaPill({
  icon,
  children,
}: {
  icon?: IconType;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-compact-control border border-border/60 bg-muted/55 px-1.5 tabular-nums type-hint normal-case tracking-normal text-muted-foreground">
      {icon && <Icon icon={icon} size="xsm" color="inherit" />}
      {children}
    </span>
  );
}
