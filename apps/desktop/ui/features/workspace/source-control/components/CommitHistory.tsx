import { History } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { RefreshGlyph, XGlyph } from '../../../../components/icons/index.js';
import { getGitWorkspaceCommitDiff } from '../../../../platform/tauri/git/source-control.js';
import { authorInitial, formatCommitDate } from '../model/format.js';
import { useGitHistory } from '../runtime/useGitHistory.js';
import {
  Action,
  CompactIconAction,
  DetailsSection,
  UnifiedDiffView,
} from './SourceControlControls.js';

export function CommitHistory({
  rootPath,
  head,
  open,
  onToggle,
}: {
  rootPath: string;
  head: string | null;
  open?: boolean;
  onToggle?: () => void;
}): React.JSX.Element {
  const [allRefs, setAllRefs] = useState(false);
  const state = useGitHistory(rootPath, head, allRefs);
  const [selected, setSelected] = useState<string | null>(null);
  const [patch, setPatch] = useState<string | null>(null);
  const [patchError, setPatchError] = useState(false);
  const live = useRef(true);
  const request = useRef(0);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      request.current++;
    };
  }, []);

  const setBranchScope = (includeAll: boolean) => {
    if (allRefs === includeAll) return;
    setAllRefs(includeAll);
    setSelected(null);
    request.current++;
  };

  const inspect = async (oid: string) => {
    if (selected === oid) {
      request.current++;
      setSelected(null);
      return;
    }
    const owner = ++request.current;
    setSelected(oid);
    setPatch(null);
    setPatchError(false);
    try {
      const result = await getGitWorkspaceCommitDiff(rootPath, oid);
      if (live.current && request.current === owner) setPatch(result);
    } catch {
      if (live.current && request.current === owner) setPatchError(true);
    }
  };

  const commits = state.page.commits;
  const currentYear = new Date().getUTCFullYear();
  return (
    <DetailsSection
      title="Commits"
      divided={false}
      defaultOpen
      open={open}
      onToggle={onToggle}
      badge={commits.length ? `${commits.length}${state.page.hasMore ? '+' : ''}` : undefined}
    >
      <div className="mb-2 flex h-6 items-center justify-between gap-1.5">
        <div
          role="radiogroup"
          aria-label="Branch scope"
          className="flex h-6 items-center gap-0.5 rounded-compact-control border border-border/60 bg-muted/50 p-0.5"
        >
          <button
            type="button"
            role="radio"
            aria-checked={!allRefs}
            onClick={() => setBranchScope(false)}
            className={`h-5 cursor-pointer rounded-compact-control px-2 type-micro font-medium outline-none transition-colors duration-(--duration-fast) ${
              !allRefs
                ? 'bg-background text-foreground shadow-inset-hairline'
                : 'text-muted-foreground interactive-surface hover:text-foreground'
            }`}
          >
            Current
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={allRefs}
            onClick={() => setBranchScope(true)}
            className={`h-5 cursor-pointer rounded-compact-control px-2 type-micro font-medium outline-none transition-colors duration-(--duration-fast) ${
              allRefs
                ? 'bg-background text-foreground shadow-inset-hairline'
                : 'text-muted-foreground interactive-surface hover:text-foreground'
            }`}
          >
            All branches
          </button>
        </div>
        <CompactIconAction
          label="Refresh history"
          icon={RefreshGlyph}
          disabled={state.loading}
          onClick={() => void state.refresh()}
        />
      </div>

      {state.error && <ErrorNotice title="Couldn't load commits" description={state.error} />}

      {!state.loading && !commits.length && (
        <p className="px-1 py-1 text-xs text-muted-foreground">
          {state.error ? 'Unavailable' : 'No commits yet.'}
        </p>
      )}

      {commits.length > 0 && (
        <ol className="-mx-1 flex flex-col">
          {commits.map((commit, index) => {
            const isSelected = selected === commit.oid;
            const isHead = index === 0 && !allRefs;
            const isLast = index === commits.length - 1;
            return (
              <li key={commit.oid} className="group/commit flex items-stretch gap-1.5">
                <div aria-hidden="true" className="flex w-3.5 shrink-0 flex-col items-center">
                  <span className={`h-2.5 w-px ${index === 0 ? 'bg-transparent' : 'bg-border'}`} />
                  <span
                    className={`size-2 shrink-0 rounded-full transition-colors duration-(--duration-fast) ${
                      isSelected || isHead
                        ? 'bg-primary ring-2 ring-primary/20'
                        : 'border border-border-strong bg-sidebar group-hover/commit:border-primary/70'
                    }`}
                  />
                  <span className={`w-px flex-1 ${isLast ? 'bg-transparent' : 'bg-border'}`} />
                </div>

                <div
                  className={`mb-0.5 min-w-0 flex-1 rounded-compact-control px-1.5 py-1 ${
                    isSelected ? 'bg-accent/60' : 'interactive-surface'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void inspect(commit.oid)}
                    className="block w-full cursor-pointer truncate text-left text-xs font-medium text-foreground/95 outline-none focus-visible:underline"
                    title={commit.subject}
                  >
                    {commit.subject}
                  </button>

                  <div className="mt-1 flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5 type-micro text-muted-foreground">
                      <span
                        aria-hidden="true"
                        className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-border bg-muted font-medium text-foreground/75"
                      >
                        {authorInitial(commit.author)}
                      </span>
                      <span className="truncate">{commit.author}</span>
                      <span aria-hidden="true" className="text-muted-foreground/50">
                        ·
                      </span>
                      <time className="shrink-0" dateTime={commit.date}>
                        {formatCommitDate(commit.date, currentYear)}
                      </time>
                    </div>

                    <code
                      className={`shrink-0 rounded-compact-control bg-muted px-1 font-mono type-micro text-muted-foreground transition-opacity duration-(--duration-fast) ${
                        isSelected
                          ? 'opacity-100'
                          : 'opacity-0 group-hover/commit:opacity-100 group-focus-within/commit:opacity-100'
                      }`}
                    >
                      {commit.oid.slice(0, 7)}
                    </code>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {state.loading && (
        <p role="status" className="py-1.5 text-xs text-muted-foreground">
          Loading commits...
        </p>
      )}

      {state.page.hasMore && (
        <div className="mt-1.5">
          <Action
            icon={History}
            fullWidth
            disabled={state.loading}
            onClick={() => void state.loadMore()}
          >
            Load older commits
          </Action>
        </div>
      )}

      {selected && (
        <div className="mt-2 overflow-hidden rounded-compact-control border border-border bg-card shadow-inset-hairline">
          <div className="flex h-7 items-center justify-between gap-2 border-b border-border bg-muted/30 px-2">
            <code className="font-mono type-micro text-foreground">{selected.slice(0, 7)}</code>
            <CompactIconAction
              label="Close patch"
              icon={XGlyph}
              onClick={() => {
                request.current++;
                setSelected(null);
              }}
            />
          </div>
          {patchError ? (
            <>
              <ErrorNotice title="Couldn't load this commit" description="Choose the commit again to try again." />
              <p className="px-2 py-2 text-xs text-muted-foreground">Unavailable</p>
            </>
          ) : patch === null ? (
            <p role="status" className="px-2 py-2 text-xs text-muted-foreground">
              Loading patch...
            </p>
          ) : (
            <UnifiedDiffView patch={patch} />
          )}
        </div>
      )}
    </DetailsSection>
  );
}
