import { useActivityElapsed } from '../hooks/useActivityElapsed.js';

/** Compact, decorative work indicator for a running thread, timed from its turn's start. */
export function ThreadLoadingIndicator({ label = 'Working', startedAt }: {
  label?: string;
  /** Epoch ms when the running turn began; null while not yet known. */
  startedAt: number | null;
}): React.JSX.Element {
  const elapsed = useActivityElapsed(startedAt);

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
