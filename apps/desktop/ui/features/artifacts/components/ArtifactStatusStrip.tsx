interface StripAction {
  label: string;
  onClick: () => void;
}

interface ArtifactStatusStripProps {
  message: string;
  actions: readonly StripAction[];
  /** `alert` is announced immediately; everything else is a polite status. */
  tone?: 'status' | 'alert';
}

/** One thin line under the toolbar for the single most important thing to say right now. */
export function ArtifactStatusStrip({ message, actions, tone = 'status' }: ArtifactStatusStripProps): React.JSX.Element {
  return (
    <div
      role={tone}
      className="flex h-7 shrink-0 items-center justify-between gap-3 border-b border-border bg-muted px-3 type-caption text-muted-foreground"
    >
      <span className="min-w-0 truncate">{message}</span>
      <span className="flex shrink-0 items-center gap-1">
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            onClick={action.onClick}
            className="h-5 rounded-sm px-1.5 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            {action.label}
          </button>
        ))}
      </span>
    </div>
  );
}
