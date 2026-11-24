import { useEffect, useId, useRef, useState } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { AiReviewGlyph } from '../../../../components/icons/index.js';
import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';
import type { GitWorkspaceAction } from '../../../../platform/tauri/git/source-control-types.js';
import { useSourceControl } from '../runtime/useSourceControl.js';
import { ChangesPane } from './ChangesPane.js';
import { HistoryPane } from './HistoryPane.js';
import { PullRequestPane } from './PullRequestPane.js';
import { RepositorySetup } from './RepositorySetup.js';
import { Action } from './SourceControlControls.js';
import { SourceControlHeader } from './SourceControlHeader.js';
import { panelId, SourceControlTabs, tabId, type SourceControlTab } from './SourceControlTabs.js';

export interface SourceControlPanelProps {
  rootPath: string;
  onOpenChange: (change: ChangeEntry) => void;
  onReview: () => void;
  onChanged: () => void;
  onOpenPath?: (path: string, line?: number) => void;
  unsavedPaths?: readonly string[];
  /** Bumps when files change outside source control, such as an editor save. */
  refreshSignal?: number;
}

/** A new root owns a new draft, request lifetime and confirmation target. */
export function SourceControlPanel(props: SourceControlPanelProps): React.JSX.Element {
  return <SourceControlResource key={props.rootPath} {...props} />;
}

function SourceControlResource({
  rootPath,
  onOpenChange,
  onReview,
  onChanged,
  onOpenPath,
  unsavedPaths = [],
  refreshSignal = 0,
}: SourceControlPanelProps): React.JSX.Element {
  const state = useSourceControl(rootPath, onChanged);
  const scope = useId();
  const lastSignal = useRef(refreshSignal);
  const { busy: stateBusy, refresh: refreshState } = state;
  // An action's own change notification is already covered by its follow-up read.
  useEffect(() => {
    if (lastSignal.current === refreshSignal) return;
    lastSignal.current = refreshSignal;
    if (!stateBusy) refreshState();
  }, [refreshSignal, stateBusy, refreshState]);
  const [tab, setTab] = useState<SourceControlTab>('changes');
  const [visitedPr, setVisitedPr] = useState(false);
  const [visitedHistory, setVisitedHistory] = useState(false);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const selectTab = (next: SourceControlTab) => {
    setTab(next);
    if (next === 'pullRequest') setVisitedPr(true);
    if (next === 'history') setVisitedHistory(true);
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  };
  const [unsavedError, setUnsavedError] = useState(false);
  const snapshot = state.snapshot;
  const actionBusy = state.busy || state.blocked;
  const run = (action: GitWorkspaceAction): Promise<boolean> => {
    const rewrites = [
      'switchBranch',
      'createBranch',
      'renameBranch',
      'rebase',
      'pull',
      'stashApply',
      'stashPop',
      'stashSave',
      'continueOperation',
      'abortOperation',
      'discard',
    ];
    if (unsavedPaths.length && rewrites.includes(action.kind)) {
      setUnsavedError(true);
      return Promise.resolve(false);
    }
    if (action.kind === 'stage' && action.paths.some((path) => unsavedPaths.includes(path))) {
      setUnsavedError(true);
      return Promise.resolve(false);
    }
    setUnsavedError(false);
    return state.run(action);
  };

  if (snapshot?.isRepository === false)
    return (
      <RepositorySetup
        rootPath={rootPath}
        busy={state.busy}
        blocked={state.blocked}
        error={state.error}
        onInitialize={() => void run({ kind: 'initialize' })}
        onRefresh={state.refresh}
        onDismiss={state.dismissError}
      />
    );

  const changeCount = snapshot?.files.length ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-sidebar text-foreground" aria-label="Source control">
      <SourceControlHeader
        snapshot={snapshot}
        busy={state.busy}
        blocked={state.blocked}
        loading={state.loading}
        onRefresh={state.refresh}
        run={run}
      />

      <SourceControlTabs
        scope={scope}
        selected={tab}
        changeCount={changeCount}
        onSelect={selectTab}
      />

      <div ref={scrollerRef} className="thread-scroller min-h-0 flex-1 overflow-y-auto pb-2">
        {state.error && (
          <ErrorNotice
            title="Source control action unavailable"
            description={state.error}
            onDismiss={state.dismissError}
          />
        )}
        {unsavedError && (
          <ErrorNotice
            title="Save open files first"
            description="Save your editor changes before updating these files on disk."
            onDismiss={() => setUnsavedError(false)}
          />
        )}
        {state.loading && !snapshot && (
          <LoadingIndicator
            label="Loading repository..."
            className="px-2.5 py-3 text-xs text-muted-foreground"
          />
        )}
        {!state.loading && !snapshot && state.error && (
          <p className="px-2.5 py-3 text-xs text-muted-foreground">Unavailable</p>
        )}
        <div
          role="tabpanel"
          id={panelId(scope, 'changes')}
          aria-labelledby={tabId(scope, 'changes')}
          hidden={tab !== 'changes'}
        >
          {snapshot && (
            <ChangesPane
              key={snapshot.branch ?? snapshot.head ?? 'unborn'}
              snapshot={snapshot}
              busy={actionBusy}
              run={run}
              onOpenChange={onOpenChange}
              unsavedPaths={unsavedPaths}
            />
          )}
        </div>
        <div
          role="tabpanel"
          id={panelId(scope, 'history')}
          aria-labelledby={tabId(scope, 'history')}
          hidden={tab !== 'history'}
        >
          {snapshot && visitedHistory && (
            <HistoryPane snapshot={snapshot} busy={actionBusy} run={run} rootPath={rootPath} />
          )}
        </div>
        <div
          role="tabpanel"
          id={panelId(scope, 'pullRequest')}
          aria-labelledby={tabId(scope, 'pullRequest')}
          hidden={tab !== 'pullRequest'}
        >
          {visitedPr && (
            <PullRequestPane
              key={snapshot?.branch ?? snapshot?.head ?? 'unborn'}
              rootPath={rootPath}
              base=""
              onOpenPath={onOpenPath}
              headOid={snapshot?.head ?? null}
              published={Boolean(snapshot?.upstream) && snapshot?.ahead === 0 && snapshot?.behind === 0}
              remoteAvailable={snapshot ? snapshot.hasRemote : true}
            />
          )}
        </div>
      </div>

      <div className="shrink-0 border-t border-border bg-sidebar px-2.5 py-1.5">
        <Action
          aria-label="Review"
          icon={AiReviewGlyph}
          fullWidth
          onClick={onReview}
        >
          Review
        </Action>
      </div>
    </div>
  );
}
