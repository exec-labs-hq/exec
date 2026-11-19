import { GitPullRequestDraft, Zap, ZapOff } from 'lucide-react';
import { useState } from 'react';
import type { PullRequest } from '../../../../platform/tauri/git/pull-request-types.js';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { usePullRequestExtras } from '../runtime/usePullRequestExtras.js';
import { ConfirmAction } from './ConfirmAction.js';
import { PanelDisclosure } from './PanelDisclosure.js';
import { PullRequestCheckTools } from './PullRequestCheckTools.js';
import { usePullRequestProvider } from './PullRequestProvider.js';
import { PullRequestReviewTools } from './PullRequestReviewTools.js';
import { Action } from './SourceControlControls.js';

export type PrExtraToolId = 'reviewers' | 'reactions' | 'progress' | 'diagnostics';

/** Less frequent review controls stay out of the daily read-and-reply flow. */
export function PullRequestExtras(props: {
  rootPath: string;
  pr: PullRequest;
  disabled: boolean;
  open?: boolean;
  onToggle?: () => void;
  onChanged: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  repositoryKey?: string;
}): React.JSX.Element {
  return (
    <ExtrasResource
      key={`${props.rootPath}:${props.repositoryKey}:${props.pr.number}:${props.pr.headRefOid}`}
      {...props}
    />
  );
}

function ExtrasResource({
  rootPath,
  pr,
  disabled,
  open,
  onToggle,
  onChanged,
  onBusyChange,
  repositoryKey,
}: {
  rootPath: string;
  pr: PullRequest;
  disabled: boolean;
  open?: boolean;
  onToggle?: () => void;
  onChanged: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  repositoryKey?: string;
}): React.JSX.Element {
  const state = usePullRequestExtras(rootPath, pr.number, onChanged, onBusyChange, repositoryKey);
  const [openTool, setOpenTool] = useState<PrExtraToolId | null>(null);
  const toggleTool = (id: PrExtraToolId) =>
    setOpenTool((current) => (current === id ? null : id));

  const { capabilities, label } = usePullRequestProvider();
  const autoMethod =
    capabilities.mergeMethods?.includes('squash') || !capabilities.mergeMethods
      ? 'squash'
      : (capabilities.mergeMethods[0] ?? 'merge');
  const busy = disabled || state.busy || state.uncertain || !repositoryKey;
  const showOpenActions =
    pr.state === 'OPEN' && ((!pr.isDraft && capabilities.draft) || capabilities.autoMerge !== false);

  return (
    <PanelDisclosure title="More review tools" open={open} onToggle={onToggle}>
      <div className="flex flex-col gap-1.5">
        {state.error && (
          <ErrorNotice
            title="Couldn't update pull request"
            description={state.error}
            onDismiss={state.dismissError}
            action={
              state.uncertain
                ? {
                    label: 'Check current result',
                    onClick: async () => {
                      await state.resync();
                    },
                  }
                : undefined
            }
          />
        )}
        {showOpenActions && (
          <div className="flex flex-col gap-1.5 pb-1">
            {!pr.isDraft && capabilities.draft && (
              <Action
                icon={GitPullRequestDraft}
                fullWidth
                disabled={busy}
                onClick={() => void state.run({ kind: 'draft', number: pr.number })}
              >
                Convert to draft
              </Action>
            )}
            {!pr.isDraft && capabilities.autoMerge !== false && (
              <ConfirmAction
                key={pr.headRefOid}
                label="Enable auto-merge"
                tone="primary"
                icon={Zap}
                fullWidth
                disabled={busy}
                description={`Enable ${autoMethod} for request #${pr.number} at ${pr.headRefOid.slice(0, 8)} when ${label}'s requirements pass.`}
                onConfirm={() =>
                  state.run({
                    kind: 'autoMerge',
                    number: pr.number,
                    method: autoMethod,
                    headOid: pr.headRefOid,
                    enabled: true,
                  })
                }
              />
            )}
            {capabilities.autoMerge !== false && (
              <Action
                icon={ZapOff}
                fullWidth
                disabled={busy}
                onClick={() =>
                  void state.run({
                    kind: 'autoMerge',
                    number: pr.number,
                    method: autoMethod,
                    headOid: pr.headRefOid,
                    enabled: false,
                  })
                }
              >
                Disable auto-merge
              </Action>
            )}
          </div>
        )}
        <PullRequestReviewTools
          pr={pr}
          state={state}
          disabled={busy}
          openTool={openTool}
          onToggleTool={toggleTool}
        />
        <PullRequestCheckTools
          pr={pr}
          state={state}
          disabled={busy}
          open={openTool === 'diagnostics'}
          onToggle={() => toggleTool('diagnostics')}
        />
      </div>
    </PanelDisclosure>
  );
}
