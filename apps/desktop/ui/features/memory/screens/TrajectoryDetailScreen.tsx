import { useMemo, useState } from 'react';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsRow,
} from '../../settings/public.js';
import { HarnessIcon } from '../../agents/HarnessIcon.js';
import { ChatProcessingPanel } from '../components/ChatProcessingPanel.js';
import { SessionOutcomeToken } from '../components/SessionOutcomeToken.js';
import { TrajectoryEventRow } from '../components/TrajectoryEventRow.js';
import { JudgementSummary } from '../components/JudgementSummary.js';
import { MemoryDetailSkeleton } from '../components/MemoryListSkeleton.js';
import { TRAJECTORY_EVENT_PAGE_SIZE, useTrajectoryDetail } from '../runtime/useTrajectoryDetail.js';
import { useChatProcessing } from '../runtime/useChatProcessing.js';
import { processingById } from '../model/chat-processing.js';
import { formatDateRange } from '../model/time.js';
import { projectDisplayText } from '../model/project-labels.js';
import type { ProjectSummary } from '../model/types.js';
import { sessionStatus, trajectoryTitle } from '../model/trajectory-display.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { BackLink } from '../components/BackLink.js';

export interface TrajectoryDetailScreenProps {
  trajectoryId: string;
  projectName?: string | null;
  projects?: readonly ProjectSummary[];
  onBack: () => void;
  backLabel?: string;
  /** Follows a link such as Open settings or Review. */
  onNavigate: (route: string) => void;
}

export function TrajectoryDetailScreen({
  trajectoryId,
  projectName,
  projects = [],
  onBack,
  backLabel = 'Trajectories',
  onNavigate,
}: TrajectoryDetailScreenProps): React.JSX.Element {
  const { trajectory, events, hasMore, loading, loadingMore, error, moreError, loadMore, refreshTrajectory } =
    useTrajectoryDetail(trajectoryId);
  const [expandedEventIds, setExpandedEventIds] = useState<Set<string>>(new Set());
  const loadedProcessing = useMemo(() => processingById(trajectory ? [trajectory] : []), [trajectory]);
  const chats = useChatProcessing({ loaded: loadedProcessing, onSettled: () => void refreshTrajectory() });
  const processing = chats.current(trajectoryId);

  const toggleEventExpand = (eventId: string) => {
    setExpandedEventIds((curr) => {
      const next = new Set(curr);
      if (next.has(eventId)) {
        next.delete(eventId);
      } else {
        next.add(eventId);
      }
      return next;
    });
  };

  const toggleAllExpanded = () => {
    // Only what is loaded: expanding never reaches for the rest of a long session.
    if (expandedEventIds.size === events.length) {
      setExpandedEventIds(new Set());
    } else {
      setExpandedEventIds(new Set(events.map((e) => e.id)));
    }
  };

  if (loading && !trajectory) {
    return <MemoryDetailSkeleton />;
  }

  if (error || !trajectory) {
    return (
      <div className="py-8 text-center">
        {error && <ErrorNotice title={error} />}
        <p className="type-caption text-muted-foreground">Session not found</p>
        <button type="button" onClick={onBack} className="interactive-surface mt-4 type-button text-foreground">
          Go back
        </button>
      </div>
    );
  }

  const coverageLabel = trajectory.coverage === 'complete' ? 'Complete' : 'Partial';
  const agentName = formatMemoryAgentName(trajectory.harness_id);
  const resolvedProjectName = projectDisplayText(projects, trajectory.project_id) ?? projectName;

  return (
    <div className="flex flex-col gap-6">
      <BackLink label={backLabel} onClick={onBack} />

      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="mt-1">
            <HarnessIcon harnessId={trajectory.harness_id} label={agentName} size="lg" />
          </div>
          <div>
            <h1 className="type-display text-foreground">{trajectoryTitle(trajectory)}</h1>
            <p className="mt-1 type-caption text-muted-foreground">
              {resolvedProjectName ? `${resolvedProjectName} - ` : ''}
              {formatDateRange(trajectory.started_at, trajectory.ended_at)}
            </p>
          </div>
        </div>
      </div>

      {processing ? (
        <ChatProcessingPanel
          chat={processing}
          nativeSessionId={trajectory.native_session_id}
          pending={chats.pendingId === trajectoryId}
          error={chats.error}
          onProcess={() => void chats.process(trajectoryId)}
          onSkip={() => void chats.skip(trajectoryId)}
          onOpen={onNavigate}
          onDismissError={chats.clearError}
        />
      ) : null}

      <SettingsGroup title="Coverage">
        <SettingsRow
          title={coverageLabel}
          description={`${trajectory.visible_event_count} visible events`}
          control={<SessionOutcomeToken outcome={sessionStatus(trajectory)} />}
        />
        <SettingsRow
          title="Session ID"
          description={`${agentName}'s own ID for this session`}
          control={<span className="max-w-64 truncate font-mono type-hint normal-case tracking-normal text-muted-foreground select-all" title={trajectory.native_session_id}>{trajectory.native_session_id}</span>}
        />
      </SettingsGroup>

      <JudgementSummary judgement={trajectory.judgement} judgedAt={trajectory.judged_at} />

      <SettingsGroup
        title="Activity"
        action={
          events.length > 0 ? (
            <SettingsButton
              label={expandedEventIds.size === events.length ? 'Collapse all' : 'Expand all'}
              variant="quiet"
              onClick={toggleAllExpanded}
            />
          ) : undefined
        }
      >
        {events.length > 0 ? (
          events.map((ev) => (
            <TrajectoryEventRow
              key={ev.id}
              event={ev}
              isSelectMode={false}
              isSelected={false}
              onToggleSelect={() => undefined}
              expanded={expandedEventIds.has(ev.id)}
              onToggleExpand={() => toggleEventExpand(ev.id)}
            />
          ))
        ) : (
          <div className="p-4 type-caption text-muted-foreground">No events recorded for this session.</div>
        )}
        {moreError && <SettingsError message={moreError} />}
        {hasMore && (
          <div className="flex justify-center border-t border-border p-2">
            <SettingsButton
              label={`Show ${TRAJECTORY_EVENT_PAGE_SIZE} more`}
              variant="quiet"
              onClick={() => void loadMore()}
              busy={loadingMore}
            />
          </div>
        )}
      </SettingsGroup>

    </div>
  );
}
