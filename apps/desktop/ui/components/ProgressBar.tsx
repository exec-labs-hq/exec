/** Canonical 3px design-system progress bar (`ui-loading` & `design-system.md`). */
export function ProgressBar({
  label,
  value,
  indeterminate = false,
  className = '',
}: {
  label: string;
  value?: number;
  indeterminate?: boolean;
  className?: string;
}): React.JSX.Element {
  const clamped = value === undefined ? 0 : Math.min(100, Math.max(0, Math.round(value)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : clamped}
      className={`h-[3px] w-full overflow-hidden rounded-pill bg-muted ${className}`.trim()}
    >
      <div
        className={
          indeterminate
            ? 'h-full w-1/3 animate-pulse rounded-pill bg-primary'
            : 'h-full rounded-pill bg-primary transition-[width] duration-(--duration-medium)'
        }
        style={indeterminate ? undefined : { width: `${clamped}%` }}
      />
    </div>
  );
}
