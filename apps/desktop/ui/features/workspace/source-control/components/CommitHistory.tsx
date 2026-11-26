import { History } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { RefreshGlyph } from '../../../../components/icons/index.js';
import { getGitWorkspaceCommitDiff } from '../../../../platform/tauri/git/source-control.js';
import { formatCommitDate } from '../model/format.js';
import { useGitHistory } from '../runtime/useGitHistory.js';
import { CommitPatchCard } from './CommitPatchCard.js';
import { PanelDisclosure } from './PanelDisclosure.js';
import { Action, CompactIconAction } from './SourceControlControls.js';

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
  const scopeId = useId();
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
  const hasFooterAfterList = state.loading || state.page.hasMore;
  const radioClass = (active: boolean) =>
    `h-5 cursor-pointer rounded-compact-control px-2 type-micro font-medium outline-none transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-ring ${
      active
        ? 'bg-background text-foreground shadow-inset-hairline'
        : 'text-muted-foreground interactive-surface hover:text-foreground'
    }`;

  return (
    <PanelDisclosure
      title="Commits"
      defaultOpen
      open={open}
      onToggle={onToggle}
      description={commits.length ? `${commits.length}${state.page.hasMore ? '+' : ''}` : undefined}
    >
      <div className="mb-2 flex h-6 items-center justify-between gap-1.5">
        <div
          role="radiogroup"
          aria-label="Branch scope"
          className="flex h-6 items-center gap-0.5 rounded-compact-control border border-border/60 bg-muted/50 p-0.5"
        >
          <button type="button" role="radio" aria-checked={!allRefs} onClick={() => setBranchScope(false)} className={radioClass(!allRefs)}>
            Current
          </button>
          <button type="button" role="radio" aria-checked={allRefs} onClick={() => setBranchScope(true)} className={radioClass(allRefs)}>
            All branches
          </button>
        </div>
        <CompactIconAction label="Refresh history" icon={RefreshGlyph} disabled={state.loading} onClick={() => void state.refresh()} />
      </div>

      {state.error && <ErrorNotice title="Couldn't load commits" description={state.error} />}

      {!state.loading && !commits.length && (
        <p className="px-1 py-1 text-xs text-muted-foreground">
          {state.error ? 'Unavailable' : 'No commits yet.'}
        </p>
      )}

      {commits.length > 0 && (
        <ol
          className={`-mx-2.5 flex flex-col divide-y divide-border/60 border-t border-border ${
            hasFooterAfterList ? 'border-b' : '-mb-2'
          }`}
        >
          {commits.map((commit) => {
            const isSelected = selected === commit.oid;
            const isHead = head !== null && commit.oid === head;
            const patchId = `${scopeId}-patch-${commit.oid}`;
            return (
              <li key={commit.oid} className={`group/commit ${isSelected ? 'bg-accent/30' : ''}`}>
                <button
                  type="button"
                  aria-expanded={isSelected}
                  aria-controls={isSelected ? patchId : undefined}
                  onClick={() => void inspect(commit.oid)}
                  className={`block w-full cursor-pointer px-2.5 py-1.5 text-left interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                    isSelected ? 'bg-accent/60' : ''
                  }`}
                >
                  <span className="flex w-full min-w-0 items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground/95">
                      {commit.subject}
                    </span>
                    {isHead && (
                      <>{' '}<span className="shrink-0 rounded-compact-control bg-muted px-1 type-micro font-medium text-muted-foreground">HEAD</span></>
                    )}
                  </span>
                  <span className="sr-only">{' - '}</span>
                  <span className="mt-0.5 flex items-center gap-2 type-micro text-muted-foreground">
                    <span className="min-w-0 flex-1 truncate">{commit.author}</span>
                    <span className="sr-only">{' - '}</span>
                    <code
                      className={`shrink-0 font-mono transition-opacity duration-(--duration-fast) ${
                        isSelected
                          ? 'opacity-100'
                          : 'opacity-0 group-hover/commit:opacity-100 group-focus-within/commit:opacity-100'
                      }`}
                    >
                      {commit.oid.slice(0, 7)}
                    </code>
                    <span className="sr-only">{' - '}</span>
                    <time className="shrink-0 tabular-nums" dateTime={commit.date}>
                      {formatCommitDate(commit.date, currentYear)}
                    </time>
                  </span>
                </button>
                {isSelected && (
                  <CommitPatchCard
                    id={patchId}
                    oid={commit.oid}
                    patch={patch}
                    patchError={patchError}
                    onClose={() => { request.current++; setSelected(null); }}
                  />
                )}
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
          <Action icon={History} fullWidth disabled={state.loading} onClick={() => void state.loadMore()}>
            Load older commits
          </Action>
        </div>
      )}
    </PanelDisclosure>
  );
}
