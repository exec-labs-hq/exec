import { X } from 'lucide-react';

/** Sits under the title chip while a save is waiting for a name; the close button dismisses it without changing anything. */
export function ArtifactNameHint({ onDismiss }: { onDismiss: () => void }): React.JSX.Element {
  return (
    <div
      role="status"
      className="absolute left-2 top-full z-10 flex w-48 items-center gap-1 rounded-card border border-border bg-card py-1 pl-2.5 pr-1 type-caption text-muted-foreground shadow-panel"
    >
      <span className="min-w-0 flex-1 truncate">Name it to save</span>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onDismiss}
        className="flex size-5 shrink-0 items-center justify-center rounded-sm interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        <X size={12} aria-hidden="true" />
      </button>
    </div>
  );
}
