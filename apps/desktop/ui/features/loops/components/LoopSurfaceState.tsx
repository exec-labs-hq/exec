import type { StatusDotVariant } from '@astryxdesign/core/StatusDot';

export const SECTION_LABEL = 'text-[11.5px] font-medium text-muted-foreground';

export function StatePill({
  variant,
  label,
  quiet,
  title,
}: {
  variant: StatusDotVariant;
  label: string;
  quiet?: boolean;
  title?: string;
}): React.JSX.Element {
  const color =
    variant === 'success'
      ? 'text-success'
      : variant === 'warning'
        ? 'text-warning'
        : variant === 'error'
          ? 'text-destructive'
          : 'text-muted-foreground';

  return (
    <span
      title={title}
      className={`inline-flex min-w-0 shrink-0 items-center rounded-sm text-[11px] font-medium ${
        quiet ? color : `bg-muted/70 px-2 py-0.5 ${color}`
      }`}
    >
      <span className="truncate">{label}</span>
    </span>
  );
}

export function Dot(): React.JSX.Element {
  return <span className="px-1 text-muted-foreground/30 font-normal">/</span>;
}

export function SectionHeading({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="mb-2.5 flex items-center justify-between gap-4">
      <h2 className="text-[13.5px] font-medium tracking-[-0.01em] text-foreground">{title}</h2>
      {children}
    </div>
  );
}

export function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="min-w-0">
      <p className={SECTION_LABEL}>{label}</p>
      <div className="mt-1 truncate text-[12.5px] text-foreground">{children}</div>
    </div>
  );
}
