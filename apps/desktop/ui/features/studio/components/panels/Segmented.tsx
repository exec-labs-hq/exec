/** A small labelled radiogroup of text choices (export format, PNG scale). Arrow keys move the choice. */
export function Segmented<V extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: V;
  options: readonly { value: V; label: string }[];
  onChange: (value: V) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex h-8 w-full rounded-sm bg-muted p-0.5"
    >
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          title={option.label}
          role="radio"
          aria-checked={option.value === value}
          tabIndex={option.value === value ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const step = event.key === "ArrowRight" ? 1 : options.length - 1;
            const next = options[(index + step) % options.length];
            if (next) onChange(next.value);
          }}
          className={`flex-1 whitespace-nowrap rounded-compact-control px-2 type-caption transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40 ${
            option.value === value
              ? "bg-accent text-foreground"
              : "text-muted-foreground interactive-surface hover:text-foreground"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
