import { Icon } from '@astryxdesign/core/Icon';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { IconAction } from '../../../../components/IconAction.js';
import { RefreshGlyph, RepoGlyph } from '../../../../components/icons/index.js';

export function RepositorySetup({
  rootPath,
  busy,
  blocked,
  error,
  onInitialize,
  onRefresh,
  onDismiss,
}: {
  rootPath: string;
  busy: boolean;
  blocked: boolean;
  error: string | null;
  onInitialize: () => void;
  onRefresh: () => void;
  onDismiss: () => void;
}): React.JSX.Element {
  const name = rootPath.split('/').filter(Boolean).at(-1) ?? 'this folder';
  return (
    <section
      aria-label="Source control"
      className="flex min-h-0 flex-1 flex-col bg-sidebar text-foreground"
    >
      <header className="flex h-9 shrink-0 items-center justify-between px-3">
        <span className="type-caption font-medium text-muted-foreground">Source control</span>
        <IconAction
          label="Refresh source control"
          icon={RefreshGlyph}
          disabled={busy}
          onClick={onRefresh}
        />
      </header>
      <div className="flex flex-1 flex-col justify-center px-3 pb-6">
        <div className="flex flex-col items-start gap-3 rounded-card border border-dashed border-border bg-card/50 p-4 shadow-inset-hairline interactive-card">
          <span className="flex size-9 items-center justify-center rounded-sm border border-border bg-muted text-muted-foreground">
            <Icon icon={RepoGlyph} size="sm" color="inherit" />
          </span>
          <div>
            <h3 className="break-words text-sm font-semibold text-foreground">
              Start a history for {name}
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              Track file changes, create commits, and keep your work organized in this folder.
              Connecting a remote is optional.
            </p>
          </div>
          <button
            type="button"
            disabled={busy || blocked}
            onClick={onInitialize}
            className="inline-flex h-7 w-full cursor-pointer items-center justify-center rounded-sm border border-primary/50 bg-primary px-3 type-button text-primary-foreground shadow-inset-hairline outline-none transition-opacity duration-(--duration-fast) hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/70 disabled:pointer-events-none disabled:cursor-default disabled:border-border disabled:bg-muted disabled:text-muted-foreground"
          >
            {busy ? 'Initializing...' : 'Initialize repository'}
          </button>
        </div>
        {error && (
          <div className="mt-3">
            <ErrorNotice
              title="Couldn't initialize this folder"
              description={error}
              onDismiss={onDismiss}
            />
          </div>
        )}
      </div>
    </section>
  );
}
