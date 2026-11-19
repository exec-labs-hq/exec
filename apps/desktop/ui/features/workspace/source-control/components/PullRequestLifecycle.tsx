import {
  CheckCircle2,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
} from 'lucide-react';
import { useState } from 'react';
import type {
  PullRequest,
  PullRequestAction,
} from '../../../../platform/tauri/git/pull-request-types.js';
import { ConfirmAction } from './ConfirmAction.js';
import { PanelDisclosure } from './PanelDisclosure.js';
import { PullRequestEdit } from './PullRequestForms.js';
import { usePullRequestProvider } from './PullRequestProvider.js';
import { Action, CompactSelect } from './SourceControlControls.js';

export function PullRequestLifecycle({
  pr,
  busy,
  open,
  onToggle,
  run,
}: {
  pr: PullRequest;
  busy: boolean;
  open?: boolean;
  onToggle?: () => void;
  run: (action: PullRequestAction) => Promise<boolean>;
}): React.JSX.Element {
  const { capabilities, provider } = usePullRequestProvider();
  const [method, setMethod] = useState<'squash' | 'merge' | 'rebase'>('squash');
  const methods: Array<'merge' | 'squash' | 'rebase'> =
    capabilities.mergeMethods ??
    (provider === 'github' ? ['squash', 'merge', 'rebase'] : ['merge', 'squash']);
  const effectiveMethod = methods.includes(method) ? method : (methods[0] ?? 'merge');

  return (
    <PanelDisclosure title="Manage pull request" open={open} onToggle={onToggle}>
      <div className="flex flex-col gap-1.5">
        {capabilities.merge && methods.length > 0 && pr.state === 'OPEN' && (
          <>
            <CompactSelect
              ariaLabel="Merge method"
              value={effectiveMethod}
              disabled={busy}
              onChange={setMethod}
              options={methods.map((item) => ({
                value: item,
                label:
                  item === 'squash'
                    ? 'Squash and merge'
                    : item === 'rebase'
                      ? 'Rebase and merge'
                      : 'Create merge commit',
              }))}
            />
            <ConfirmAction
              key={`${pr.headRefOid}:${effectiveMethod}`}
              label="Merge pull request"
              tone="primary"
              icon={GitMerge}
              fullWidth
              description={`Merge #${pr.number} into ${pr.baseRefName} using ${effectiveMethod}? This publishes commit ${pr.headRefOid.slice(0, 8)} to the base branch.`}
              disabled={busy || pr.isDraft || pr.mergeable === 'CONFLICTING'}
              onConfirm={() =>
                run({ kind: 'merge', number: pr.number, method: effectiveMethod, headOid: pr.headRefOid })
              }
            />
          </>
        )}

        {capabilities.edit && <PullRequestEdit pr={pr} busy={busy} run={run} />}

        {capabilities.ready !== false &&
          capabilities.lifecycle &&
          capabilities.draft &&
          pr.state === 'OPEN' &&
          pr.isDraft && (
            <Action
              icon={CheckCircle2}
              fullWidth
              disabled={busy}
              onClick={() => void run({ kind: 'ready', number: pr.number })}
            >
              Mark ready for review
            </Action>
          )}

        {capabilities.reopen !== false && capabilities.lifecycle && pr.state === 'CLOSED' && (
          <Action
            icon={GitPullRequest}
            fullWidth
            disabled={busy}
            onClick={() => void run({ kind: 'reopen', number: pr.number })}
          >
            Reopen pull request
          </Action>
        )}

        {capabilities.close !== false && capabilities.lifecycle && pr.state === 'OPEN' && (
          <ConfirmAction
            label="Close pull request"
            icon={GitPullRequestClosed}
            fullWidth
            description={`Close #${pr.number} without merging? The branch is kept.`}
            disabled={busy}
            onConfirm={() => run({ kind: 'close', number: pr.number })}
          />
        )}
      </div>
    </PanelDisclosure>
  );
}
