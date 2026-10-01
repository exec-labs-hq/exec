import { SettingsButton, SettingsGroup } from '../../settings/public.js';
import { CheckGlyph } from '../../../components/icons/index.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import type { ProjectSummary } from '../model/types.js';
import { hasProcessingAttention, type ProcessingItem, type ProcessingStatus } from '../model/processing.js';
import { ProcessingResultRow, ProcessingRow } from './ProcessingRow.js';
import { MemoryEmptyState } from './MemoryEmptyState.js';
import { projectDisplayText, projectIdDetail, projectLabelText, UNNAMED_PROJECT } from '../model/project-labels.js';

export interface ProcessingListProps {
  status?: ProcessingStatus | null;
  projects: readonly ProjectSummary[];
  projectId?: string | null;
  loading: boolean;
  error?: string | null;
  onRefresh?: () => void;
  onRetry: (jobId?: string | null) => void;
  onDismiss: (jobId: string) => void;
  onProcess: (trajectoryId: string) => void;
}

function group(items: ProcessingItem[], state: ProcessingItem['state']): ProcessingItem[] {
  return items.filter((item) => item.state === state);
}

function projectName(item: ProcessingItem, projects: readonly ProjectSummary[], projectId?: string | null): string | null {
  if (projectId !== null) return null;
  if (!item.project_id) return 'No project';
  return projectDisplayText(projects, item.project_id) ?? projectLabelText({ label: UNNAMED_PROJECT, detail: projectIdDetail(item.project_id) });
}

export function ProcessingList({
  status,
  projects,
  projectId,
  loading,
  error,
  onRefresh,
  onRetry,
  onDismiss,
  onProcess,
}: ProcessingListProps): React.JSX.Element {
  if (loading && !status) return <p role="status" className="type-caption text-muted-foreground">Loading processing...</p>;
  if (error && !status) {
    return (
      <div className="flex items-center justify-between gap-3">
        <p role="alert" className="type-caption text-danger">{error}</p>
        {onRefresh ? <SettingsButton label="Retry" variant="secondary" onClick={onRefresh} /> : null}
      </div>
    );
  }

  const items = status?.items ?? [];
  const working = group(items, 'running');
  const queued = group(items, 'queued');
  const attention = [...group(items, 'blocked'), ...group(items, 'failed')];
  const hasRows = items.length > 0 || (status?.recent.length ?? 0) > 0 || Boolean(status?.backlog_remaining);
  const writer = status?.writer;
  const lessons = status?.lessons_today;

  return (
    <div className="flex flex-col gap-5 [&>section]:mt-0" aria-live="polite">
      {status && (writer || lessons || hasProcessingAttention(status)) ? (
        <div className="flex flex-col gap-2 rounded-sm border border-border bg-card/40 px-3.5 py-3 shadow-panel sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            {writer ? <p className="type-caption text-foreground">{status.counts.queued} in the queue. Lessons are written by {formatMemoryAgentName(writer.harness_id)}{writer.model ? ` (${writer.model})` : ''}.</p> : null}
            {lessons ? <p className="type-hint normal-case tracking-normal text-muted-foreground">{lessons.used} of {lessons.limit} lessons written today.</p> : null}
          </div>
          {hasProcessingAttention(status) ? <SettingsButton label="Retry all" variant="secondary" onClick={() => onRetry()} /> : null}
        </div>
      ) : null}

      {working.length ? <SettingsGroup title="Working now">{working.map((item) => <ProcessingRow key={item.id} item={item} projectName={projectName(item, projects, projectId)} onRetry={onRetry} onDismiss={onDismiss} onProcess={onProcess} />)}</SettingsGroup> : null}
      {queued.length ? <SettingsGroup title="Up next">{queued.map((item) => <ProcessingRow key={item.id} item={item} projectName={projectName(item, projects, projectId)} onRetry={onRetry} onDismiss={onDismiss} onProcess={onProcess} />)}</SettingsGroup> : null}
      {attention.length ? <SettingsGroup title="Needs attention">{attention.map((item) => <ProcessingRow key={item.id} item={item} projectName={projectName(item, projects, projectId)} onRetry={onRetry} onDismiss={onDismiss} onProcess={onProcess} />)}</SettingsGroup> : null}
      {status?.recent.length ? <SettingsGroup title="Recently finished">{status.recent.map((result) => <ProcessingResultRow key={result.id} result={result} />)}</SettingsGroup> : null}
      {status?.backlog_remaining ? <p className="type-caption text-muted-foreground">{status.backlog_remaining} older chats are still being checked.</p> : null}
      {!hasRows ? <MemoryEmptyState icon={CheckGlyph} title="Nothing is being processed." description="Recent work and any items needing attention will appear here." /> : null}
    </div>
  );
}
