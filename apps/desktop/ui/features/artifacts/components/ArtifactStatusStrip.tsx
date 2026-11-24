interface StripAction {
  label: string;
  onClick: () => void;
}

interface ArtifactStatusStripProps {
  message: string;
  actions: readonly StripAction[];
}

/** One thin line under the toolbar for non-error version or download status. */
export function ArtifactStatusStrip({ message, actions }: ArtifactStatusStripProps): React.JSX.Element {
  return (
    <div
      role="status"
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
