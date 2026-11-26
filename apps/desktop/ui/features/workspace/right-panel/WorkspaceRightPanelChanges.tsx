import { useState } from 'react';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { RepoGlyph } from '../../../components/icons/index.js';
import { WorkspaceReviewSection } from '../../../features/reviews/public.js';
import { SourceControlPanel } from '../source-control/public.js';
import type { RightPanelProps } from './model.js';

type WorkspaceRightPanelChangesProps = Pick<
  RightPanelProps,
  | 'onOpenChange'
  | 'onOpenUnsavedChange'
  | 'onOpenWorkspacePath'
  | 'onRequestReview'
  | 'onWorkspaceFilesChanged'
  | 'changesVersion'
  | 'repository'
  | 'rootPath'
  | 'thread'
  | 'unsavedChanges'
>;

/** Editor buffers stay visible and protected beside the native Git workspace. */
export function WorkspaceRightPanelChanges({
  onOpenChange,
  onOpenUnsavedChange,
  onOpenWorkspacePath,
  onRequestReview,
  onWorkspaceFilesChanged,
  changesVersion,
  repository,
  rootPath,
  thread,
  unsavedChanges,
}: WorkspaceRightPanelChangesProps): React.JSX.Element {
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const openPath = (path: string): Promise<boolean> => {
    setNavigationError(null);
    return onOpenWorkspacePath(path)
      .then((opened) => {
        if (!opened) {
          setNavigationError(
            'This file is not available in the current worktree.',
          );
        }
        return opened;
      })
      .catch(() => {
        setNavigationError(
          "Couldn't open this file. Try opening it from All files.",
        );
        return false;
      });
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-sidebar text-foreground">
      {navigationError && (
        <ErrorNotice
          title="Couldn't open file"
          description={navigationError}
          onDismiss={() => setNavigationError(null)}
        />
      )}
      {unsavedChanges.length > 0 && (
        <section
          aria-label="Unsaved editor changes"
          className="shrink-0 border-b border-border/60 px-3 py-2"
        >
          <div className="flex items-center gap-1.5 text-xs text-warning">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
            <h3 className="font-medium">Unsaved in editor</h3>{' '}
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-pill bg-muted px-1.5 tabular-nums type-micro text-muted-foreground">
              {unsavedChanges.length}
            </span>
          </div>
          <p className="mt-0.5 type-micro text-muted-foreground">
            Save these files before staging or updating files on disk.
          </p>
          <div className="quiet-scrollbar mt-1 flex max-h-20 flex-col overflow-y-auto">
            {unsavedChanges.map((change) => {
              const name = change.path.split('/').at(-1) ?? change.path;
              return (
                <button
                  key={change.tabId}
                  type="button"
                  className="flex h-6 w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-1.5 text-left text-xs text-foreground/90 outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:underline"
                  title={change.path}
                  onClick={() => onOpenUnsavedChange(change)}
                >
                  <span className="min-w-0 truncate">{name}</span>
                  <span className="min-w-0 truncate type-micro text-muted-foreground">{change.path}</span>
                </button>
              );
            })}
          </div>
        </section>
      )}
      {rootPath ? (
        <SourceControlPanel
          rootPath={rootPath}
          onOpenChange={onOpenChange}
          onReview={onRequestReview}
          onChanged={() => onWorkspaceFilesChanged?.()}
          onOpenPath={openPath}
          unsavedPaths={unsavedChanges.map((change) => change.path)}
          refreshSignal={changesVersion}
        />
      ) : (
        <div className="flex flex-1 flex-col justify-center px-3 py-6">
          <EmptyStateCard
            variant="compact"
            icon={RepoGlyph}
            title="No project open"
            description="Open a project to use source control."
          />
        </div>
      )}
      <WorkspaceReviewSection
        repositoryId={repository?.id ?? null}
        threadId={thread?.id ?? null}
        onOpenPath={openPath}
      />
    </div>
  );
}
