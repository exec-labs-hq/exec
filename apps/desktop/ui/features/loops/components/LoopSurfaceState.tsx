import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';

export const SECTION_LABEL = 'text-[10px] uppercase tracking-[0.06em] text-muted-foreground';

export function StatePill({
  variant,
  label,
  quiet,
}: {
  variant: StatusDotVariant;
  label: string;
  quiet?: boolean;
}): React.JSX.Element {
  return (
    <span className={`inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-sm text-[11px] ${quiet ? 'text-muted-foreground' : 'bg-muted px-1.5 py-0.5 text-foreground'}`}>
      <span aria-hidden="true" className="inline-flex">
        <StatusDot variant={variant} label={label} />
      </span>
      <span className="truncate">{label}</span>
    </span>
  );
}

export function Dot(): React.JSX.Element {
  return <span className="px-1 text-muted-foreground/50">·</span>;
}

export function SectionHeading({ title, children }: {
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

export function Fact({ label, children }: {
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
