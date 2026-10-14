/** A small set of mutually exclusive visible choices. */
export function SettingsSegmented<Value extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string }>;
  onChange: (value: Value) => void;
  ariaLabel: string;
}): React.JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="flex h-7 shrink-0 items-center gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={
              'h-6 rounded-compact-control px-2 type-button transition-colors duration-(--duration-fast) '
              + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring '
              + (active
                ? 'border border-border-strong bg-card font-medium text-foreground shadow-xs'
                : 'border border-transparent text-muted-foreground interactive-surface hover:text-foreground')
            }
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
