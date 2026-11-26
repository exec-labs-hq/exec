import type { ReactNode } from 'react';
import { CheckGlyph } from '../../../components/icons/index.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { SettingsGroup } from '../../settings/public.js';
import { BackgroundRow } from '../components/BackgroundRow.js';
import { MemoryEmptyState } from '../components/MemoryEmptyState.js';
import { ProcessingRow } from '../components/ProcessingRow.js';
import { ReviewToolbar } from '../components/ReviewToolbar.js';
import type { ReviewView } from '../components/ReviewViewSwitch.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import type { ProcessingChat, ProcessingStatus } from '../model/processing.js';
import { projectNameOf } from '../model/project-labels.js';
import type { ProjectSummary } from '../model/types.js';
import { useProcessingOverview } from '../runtime/useProcessingOverview.js';

export interface ProcessingScreenProps {
  projectSelector?: ReactNode;
  projects: readonly ProjectSummary[];
  /** Null spans every project. */
  projectId: string | null;
  onViewChange: (view: ReviewView) => void;
  onNavigate: (route: string) => void;
}

const NEEDS_ATTENTION = ['needs_you', 'couldnt_finish'];

function projectName(chat: ProcessingChat, projects: readonly ProjectSummary[], projectId: string | null): string | null | undefined {
  return projectId === null ? projectNameOf(projects, chat.project_id) : undefined;
}

function footer(status: ProcessingStatus): string {
  const parts = [
    status.writer && `Memory agent: ${formatMemoryAgentName(status.writer.harness_id)}`,
    status.lessons_today && `${status.lessons_today.used} of ${status.lessons_today.limit} daily runs`,
  ];
  return parts.filter(Boolean).join(' - ');
}

/** What memory processing is doing for each chat, attention first, with the results that came out of it. */
export function ProcessingScreen({
  projectSelector, projects, projectId, onViewChange, onNavigate,
}: ProcessingScreenProps): React.JSX.Element {
  const overview = useProcessingOverview(projectId);
  const { status, pendingId } = overview;
  const row = (chat: ProcessingChat): React.JSX.Element => (
    <ProcessingRow
      key={chat.processing.trajectory_id}
      chat={chat}
      projectName={projectName(chat, projects, projectId)}
      pendingId={pendingId}
      onProcess={(id) => void overview.process(id)}
      onSkip={(id) => void overview.skip(id)}
      onNavigate={onNavigate}
    />
  );

  let body: ReactNode;
  if (!status) {
    body = overview.failed
      ? (
        <>
          <ErrorNotice
            title="Couldn't load processing"
            description="Try again to see the latest status."
            action={{ label: 'Try again', onClick: () => void overview.refresh() }}
          />
          <p className="py-8 text-center type-caption text-muted-foreground">Processing status unavailable.</p>
        </>
      )
      : <p role="status" className="type-caption text-muted-foreground">Checking progress...</p>;
  } else {
    const attention = status.chats.filter((chat) => NEEDS_ATTENTION.includes(chat.processing.state));
    const inProgress = status.chats.filter((chat) => !NEEDS_ATTENTION.includes(chat.processing.state));
    const idle = status.chats.length === 0 && status.background.length === 0;
    body = (
      <>
        {attention.length > 0 && <SettingsGroup title="Needs you">{attention.map(row)}</SettingsGroup>}
        {inProgress.length > 0 && <SettingsGroup title="In progress">{inProgress.map(row)}</SettingsGroup>}
        {status.more_chats > 0 && (
          <p className="type-caption text-muted-foreground">
            {status.more_chats} more {status.more_chats === 1 ? 'chat' : 'chats'} will appear as this list clears.
          </p>
        )}
        {status.background.length > 0 && (
          <SettingsGroup title="Exec">
            {status.background.map((item) => (
              <BackgroundRow key={item.id} item={item} pendingId={pendingId} onRetry={(id) => void overview.retryIndex(id)} />
            ))}
          </SettingsGroup>
        )}
        {idle && status.recent.length === 0 && (
          <MemoryEmptyState icon={CheckGlyph} title="You're all caught up." description="New chats are processed automatically." />
        )}
        {status.recent.length > 0 && <SettingsGroup title="Recently finished">{status.recent.map(row)}</SettingsGroup>}
        {footer(status) && <p className="type-caption text-muted-foreground">{footer(status)}</p>}
      </>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-5 [&>section]:mt-0">
      <ReviewToolbar projectSelector={projectSelector} view="processing" onViewChange={onViewChange} />
      {overview.error && <ErrorNotice title={overview.error} onDismiss={overview.clearError} />}
      {body}
    </div>
  );
}
