import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { ArrowDown, ArrowUp, CloudUpload } from 'lucide-react';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import {
  MoreGlyph,
  RefreshGlyph,
  RepoGlyph,
} from '../../../../components/icons/index.js';
import type {
  GitWorkspaceAction,
  GitWorkspaceSnapshot,
} from '../../../../platform/tauri/git/source-control-types.js';
import { CompactIconAction } from './SourceControlControls.js';

export function SourceControlHeader({
  snapshot,
  busy,
  blocked,
  loading,
  onRefresh,
  run,
}: {
  snapshot: GitWorkspaceSnapshot | null;
  busy: boolean;
  blocked: boolean;
  loading: boolean;
  onRefresh: () => void;
  run: (action: GitWorkspaceAction) => Promise<boolean>;
}): React.JSX.Element {
  const disabled = busy || blocked;
  const branchLabel =
    snapshot?.branch ??
    (snapshot?.head ? `Detached ${snapshot.head.slice(0, 7)}` : 'Source control');
  const branchTooltip = snapshot
    ? !snapshot.hasRemote
      ? `${branchLabel} · Local repository`
      : snapshot.upstream
        ? `${branchLabel} → ${snapshot.upstream}`
        : `${branchLabel} · Not published`
    : branchLabel;

  const statusNote = busy
    ? 'Updating repository...'
    : snapshot && !snapshot.hasRemote
      ? 'Local repository · No remote connected'
      : loading && !snapshot
        ? 'Checking repository...'
        : null;

  return (
    <header className="shrink-0 px-2.5 pt-1 pb-1">
      <div className="flex h-6 items-center gap-1">
        <span className="flex shrink-0 items-center text-muted-foreground">
          <Icon icon={RepoGlyph} size="xsm" color="inherit" />
        </span>
        <h2
          className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
          title={branchTooltip}
        >
          {branchLabel}
        </h2>

        {snapshot?.hasRemote && !snapshot.upstream && snapshot.branch && (
          <CompactIconAction
            label="Publish branch"
            icon={CloudUpload}
            disabled={disabled}
            onClick={() => void run({ kind: 'push' })}
          />
        )}

        {snapshot?.hasRemote && snapshot.upstream && snapshot.ahead > 0 && (
          <Tooltip
            content={
              snapshot.behind > 0
                ? `Push ${snapshot.ahead} (${snapshot.behind} behind)`
                : `Push ${snapshot.ahead} ${snapshot.ahead === 1 ? 'commit' : 'commits'}`
            }
            hasHoverIndication={false}
          >
            <button
              type="button"
              aria-label="Push"
              disabled={disabled || !snapshot.branch}
              onClick={() => void run({ kind: 'push' })}
              className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-compact-control border border-border bg-card px-1.5 tabular-nums type-micro font-medium text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
            >
              {snapshot.behind > 0 && (
                <span className="inline-flex items-center gap-0.5 text-muted-foreground">
                  <ArrowDown className="size-3" />
                  {snapshot.behind}
                </span>
              )}
              <span className="inline-flex items-center gap-0.5">
                <ArrowUp className="size-3 text-primary" />
                {snapshot.ahead}
              </span>
            </button>
          </Tooltip>
        )}

        {snapshot?.hasRemote && snapshot.upstream && snapshot.ahead === 0 && snapshot.behind > 0 && (
          <Tooltip
            content={`Pull ${snapshot.behind} ${snapshot.behind === 1 ? 'commit' : 'commits'}`}
            hasHoverIndication={false}
          >
            <button
              type="button"
              aria-label="Pull"
              disabled={disabled || !!snapshot.operation}
              onClick={() => void run({ kind: 'pull' })}
              className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-compact-control border border-border bg-card px-1.5 tabular-nums type-micro font-medium text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
            >
              <ArrowDown className="size-3 text-primary" />
              {snapshot.behind}
            </button>
          </Tooltip>
        )}

        <CompactIconAction
          label="Refresh source control"
          icon={RefreshGlyph}
          disabled={busy}
          onClick={onRefresh}
        />

        {snapshot?.hasRemote && (
          <DropdownMenu
            button={{
              label: 'Repository actions',
              icon: <Icon icon={MoreGlyph} size="xsm" color="inherit" />,
              isIconOnly: true,
              size: 'sm',
              variant: 'ghost',
              isDisabled: disabled,
            }}
            hasChevron={false}
            menuWidth={190}
            alignment="end"
            items={[
              {
                label: 'Fetch',
                description: 'Update remote branch information',
                isDisabled: disabled,
                onClick: () => void run({ kind: 'fetch' }),
              },
              {
                label: 'Pull',
                description: 'Bring this branch up to date',
                isDisabled: disabled || !!snapshot.operation,
                onClick: () => void run({ kind: 'pull' }),
              },
              {
                label: snapshot.upstream ? 'Push' : 'Publish branch',
                isDisabled: disabled || !snapshot.branch,
                onClick: () => void run({ kind: 'push' }),
              },
            ]}
          />
        )}
      </div>
      {statusNote && (
        <div className="mt-0.5 pl-4">
          {busy ? (
            <LoadingIndicator
              size="sm"
              label={statusNote}
              className="type-micro text-muted-foreground"
            />
          ) : (
            <p className="truncate type-micro text-muted-foreground">{statusNote}</p>
          )}
        </div>
      )}
    </header>
  );
}
