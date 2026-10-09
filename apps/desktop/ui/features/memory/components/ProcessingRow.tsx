import { Icon } from '@astryxdesign/core/Icon';
import { MemoryGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/HarnessIcon.js';
import { SettingsButton } from '../../settings/public.js';
import { attentionCopy } from './attentionCopy.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import type { ProcessingItem, ProcessingResult } from '../model/processing.js';

export interface ProcessingRowProps {
  item: ProcessingItem;
  projectName?: string | null;
  onRetry: (jobId: string) => void;
  onDismiss: (jobId: string) => void;
  onProcess: (trajectoryId: string) => void;
}

function stageCopy(item: ProcessingItem): string | null {
  if (item.state === 'queued') return 'Up next';
  if (item.kind !== 'chat') return item.kind === 'source' ? 'Reading history...' : 'Rebuilding search...';
  if (item.stage === 'checking') return 'Checking this chat...';
  if (item.stage === 'writing') return 'Writing the lesson...';
  if (item.stage === 'comparing') return 'Comparing with your memories...';
  return item.state === 'running' ? 'Working...' : null;
}

function retryCopy(nextTryAt: number | null | undefined): string | null {
  if (!nextTryAt) return null;
  const seconds = Math.max(0, nextTryAt - Math.floor(Date.now() / 1000));
  if (seconds < 60) return 'Trying again in under a minute';
  if (seconds < 3_600) return `Trying again in ${Math.ceil(seconds / 60)} minutes`;
  return `Trying again in ${Math.ceil(seconds / 3_600)} hours`;
}

function ProcessingItemIcon({ item }: { item: ProcessingItem }): React.JSX.Element {
  if (item.kind === 'index') {
    return (
      <span aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center text-icon-muted">
        <Icon icon={MemoryGlyph} size="sm" color="inherit" />
      </span>
    );
  }
  const harnessId = item.harness_id || 'agent';
  const label = item.harness_id ? formatMemoryAgentName(item.harness_id) : 'Coding agent';
  return <HarnessIcon harnessId={harnessId} label={label} size="sm" />;
}

export function ProcessingRow({ item, projectName, onRetry, onDismiss, onProcess }: ProcessingRowProps): React.JSX.Element {
  const stage = stageCopy(item);
  const attention = item.state === 'blocked' || item.state === 'failed';
  const progress = item.progress?.total ? `${item.progress.done} of ${item.progress.total}` : null;
  const retry = retryCopy(item.next_try_at);

  return (
    <div className="flex items-start justify-between gap-3 p-3.5">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-sm border border-border bg-muted/50">
          <ProcessingItemIcon item={item} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate type-caption font-medium text-foreground" title={item.title}>{item.title}</p>
          <p className="mt-0.5 truncate type-hint normal-case tracking-normal text-muted-foreground">
            {[projectName, attention ? attentionCopy(item.blocked_reason) : stage].filter(Boolean).join(' - ')}
          </p>
          {retry ? <p className="mt-0.5 truncate type-hint normal-case tracking-normal text-muted-foreground">{retry}</p> : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {progress ? <span className="type-hint normal-case tracking-normal text-muted-foreground">{progress}</span> : null}
        {attention ? (
          <>
            <SettingsButton label="Retry" ariaLabel={`Retry: ${item.title}`} variant="secondary" onClick={() => onRetry(item.id)} />
            <SettingsButton label="Dismiss" ariaLabel={`Dismiss: ${item.title}`} variant="quiet" onClick={() => onDismiss(item.id)} />
          </>
        ) : null}
        {item.state === 'queued' && item.trajectory_id ? (
          <SettingsButton label="Process now" ariaLabel={`Process now: ${item.title}`} variant="secondary" onClick={() => onProcess(item.trajectory_id!)} />
        ) : null}
      </div>
    </div>
  );
}

export function ProcessingResultRow({ result }: { result: ProcessingResult }): React.JSX.Element {
  let summary = 'Nothing reusable here.';
  if (result.suggested > 0) summary = `${result.suggested} suggested ${result.suggested === 1 ? 'lesson' : 'lessons'}`;
  else if (result.already_known) summary = 'Already known';
  else if (result.blocked_by_archive) summary = 'Matches something you archived';

  const harnessId = result.harness_id || 'agent';
  const label = result.harness_id ? formatMemoryAgentName(result.harness_id) : 'Coding agent';

  return (
    <div className="flex items-center justify-between gap-3 p-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-sm border border-border bg-muted/50">
          <HarnessIcon harnessId={harnessId} label={label} size="sm" />
        </div>
        <p className="min-w-0 truncate type-caption font-medium text-foreground" title={result.title}>{result.title}</p>
      </div>
      <p className="shrink-0 type-hint normal-case tracking-normal text-muted-foreground">{summary}</p>
    </div>
  );
}
