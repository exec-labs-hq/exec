import { Icon } from '@astryxdesign/core/Icon';
import { ArtifactsGlyph } from '../../../components/icons/index.js';

interface ArtifactEmptyStateProps {
  onOpenPicker?: () => void;
  onCompose?: (prompt: string) => void;
}

const BUTTON = "inline-flex h-7 items-center justify-center rounded-sm px-3 type-button transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70";
const ARTIFACT_STARTER_PROMPT = "Create an artifact that explains ";

/** The blank artifact's small starting point, the same card as the empty Canvas: say what to do, offer to open one. */
export function ArtifactEmptyState({ onOpenPicker, onCompose }: ArtifactEmptyStateProps): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <section aria-label="Empty artifact" className="w-full min-w-0 max-w-68 rounded-card border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="flex shrink-0 text-muted-foreground">
            <Icon icon={ArtifactsGlyph} size="sm" color="inherit" />
          </span>
          <h3 className="text-base font-semibold tracking-tight text-foreground">Nothing here yet</h3>
        </div>
        <p className="mt-1 type-caption text-muted-foreground">Ask your agent to explain something visually.</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {onOpenPicker && (
            <button
              type="button"
              onClick={onOpenPicker}
              className={`${BUTTON} bg-primary text-primary-foreground hover:bg-primary/90`}
            >
              Open artifact
            </button>
          )}
          {onCompose && (
            <button
              type="button"
              onClick={() => onCompose(ARTIFACT_STARTER_PROMPT)}
              className={`${BUTTON} border border-border text-foreground interactive-surface`}
            >
              Try a prompt
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
