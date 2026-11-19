import { Selector } from '@astryxdesign/core/Selector';
import { FileText, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { PullRequestExtraAction } from '../../../../platform/tauri/git/pull-request-extras.js';
import type { PullRequest } from '../../../../platform/tauri/git/pull-request-types.js';
import { ConfirmAction } from './ConfirmAction.js';
import { PanelDisclosure } from './PanelDisclosure.js';
import { usePullRequestProvider } from './PullRequestProvider.js';
import { Action } from './SourceControlControls.js';

export function pullRequestRunIds(pr: Pick<PullRequest, 'checks' | 'provider' | 'webBase'>): number[] {
  const ids = pr.checks.flatMap((check) => {
    try {
      const url = new URL(check.detailsUrl);
      const base = new URL(pr.webBase ?? 'https://github.com');
      const match =
        url.protocol !== 'https:' || url.origin !== base.origin
          ? null
          : pr.provider === 'gitlab' &&
              url.pathname.toLowerCase().startsWith(`${base.pathname.toLowerCase()}/-/pipelines/`)
            ? /\/-\/pipelines\/(\d+)(?:\/|$)/.exec(url.pathname)
            : (pr.provider === 'github' || !pr.provider) && url.hostname === 'github.com'
              ? /^\/[^/]+\/[^/]+\/actions\/runs\/(\d+)(?:\/|$)/.exec(url.pathname)
              : null;
      const id = Number(match?.[1]);
      return Number.isSafeInteger(id) && id > 0 ? [id] : [];
    } catch {
      return [];
    }
  });
  return [...new Set(ids)];
}

export interface PullRequestCheckToolsState {
  log: { text: string; truncated: boolean } | null;
  run: (action: PullRequestExtraAction) => Promise<boolean>;
  readLog: (runId: number) => Promise<boolean>;
}

export function PullRequestCheckTools({
  pr,
  state,
  disabled,
  open,
  onToggle,
}: {
  pr: PullRequest;
  state: PullRequestCheckToolsState;
  disabled: boolean;
  open?: boolean;
  onToggle?: () => void;
}): React.JSX.Element {
  const [run, setRun] = useState('');
  const { capabilities, label } = usePullRequestProvider();
  const ids = pullRequestRunIds(pr);
  if (ids.length === 0 || (capabilities.checkLogs === false && capabilities.rerunChecks === false)) return <></>;
  const selected = Number(run);
  const valid = ids.includes(selected);

  return (
    <PanelDisclosure title="Workflow diagnostics" nested open={open} onToggle={onToggle}>
      <div className="flex flex-col gap-1.5">
        <div className="w-full *:w-full">
          <Selector
            label="Workflow run"
            aria-label="Workflow run"
            isLabelHidden
            placeholder="Choose a workflow run"
            value={run}
            isDisabled={disabled}
            onChange={setRun}
            size="sm"
            options={ids.map((id) => ({ value: String(id), label: `Run #${id}` }))}
          />
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {capabilities.checkLogs !== false && (
            <Action
              icon={FileText}
              fullWidth
              disabled={disabled || !valid}
              onClick={() => void state.readLog(selected)}
            >
              Read logs
            </Action>
          )}
          {capabilities.rerunChecks !== false && (
            <ConfirmAction
              key={`${pr.headRefOid}:${run}`}
              label="Rerun failed"
              icon={RotateCcw}
              fullWidth
              disabled={disabled || !valid}
              description={`Rerun failed jobs from workflow #${selected} for request #${pr.number}. This starts new ${label} jobs.`}
              onConfirm={() =>
                state.run({
                  kind: 'rerunChecks',
                  number: pr.number,
                  runId: selected,
                  failedOnly: true,
                })
              }
            />
          )}
        </div>
        {state.log && (
          <div className="rounded-compact-control border border-border/70 bg-background p-2">
            <pre className="quiet-scrollbar max-h-56 overflow-auto whitespace-pre-wrap break-all font-mono type-mono text-foreground/90">
              {state.log.text || 'No failed job output is available.'}
            </pre>
            {state.log.truncated && (
              <p className="mt-1.5 border-t border-border/60 pt-1 type-micro text-muted-foreground">
                Showing an excerpt. Open the check on {label} for the complete log.
              </p>
            )}
          </div>
        )}
      </div>
    </PanelDisclosure>
  );
}
