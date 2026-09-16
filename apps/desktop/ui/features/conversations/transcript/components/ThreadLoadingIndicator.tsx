import { useActivityElapsed } from '../hooks/useActivityElapsed.js';

/** Compact, decorative work indicator for a running thread. */
export function ThreadLoadingIndicator({ label = 'Working' }: { label?: string }): React.JSX.Element {
  const elapsed = useActivityElapsed(true);

  return (
    <div className="flex items-center gap-2.5" aria-live="polite">
      <span aria-hidden="true" className="grid grid-cols-3 gap-px">
        {Array.from({ length: 9 }, (_, index) => (
          <span
            key={index}
            className="thread-loading-pixel size-1 bg-primary"
            style={{ animationDelay: `calc(var(--duration-fast) * ${index})` }}
          />
        ))}
      </span>
      <span className="type-button text-foreground">{label}</span>
      <span className="type-mono tabular-nums text-muted-foreground">{elapsed}</span>
    </div>
  );
}
