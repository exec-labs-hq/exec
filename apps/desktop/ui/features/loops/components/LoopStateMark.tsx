import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';

/** Accessible state mark shared by local and team Loop presentation. */
export function StateMark({ variant, label }: {
  variant: StatusDotVariant;
  label: string;
}): React.JSX.Element {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span aria-hidden="true" className="inline-flex">
        <StatusDot variant={variant} label={label} />
      </span>
      <span className="truncate">{label}</span>
    </span>
  );
}
