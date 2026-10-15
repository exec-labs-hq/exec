export interface SelectOption<V extends string> {
  value: V;
  label: string;
  disabled?: boolean;
}
/** Token-styled single choice. `mixed` shows a disabled "Mixed" entry until a value is picked. */
export function InspectorSelect<V extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  mixed = false,
  className = "",
}: {
  label: string;
  value: V | "";
  options: readonly SelectOption<V>[];
  onChange: (value: V) => void;
  disabled?: boolean;
  mixed?: boolean;
  className?: string;
}) {
  return (
    <select
      aria-label={label}
      value={mixed ? "" : value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value as V)}
      className={`h-7 min-w-0 rounded-sm bg-muted px-2 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40 ${className}`}
    >
      {mixed && (
        <option value="" disabled>
          Mixed
        </option>
      )}
      {options.map((option) => (
        <option key={option.value} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
