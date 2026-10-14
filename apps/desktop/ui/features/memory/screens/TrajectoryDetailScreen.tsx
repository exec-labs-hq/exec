import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { BackGlyph, PriorityUrgentGlyph } from '../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsRow,
  type SettingsStatusTone,
} from '../../settings/public.js';

function statusTokenColor(tone: SettingsStatusTone, label?: string): TokenColor {
  const normalized = label?.trim().toLowerCase();
  if (normalized === 'reviewed' || normalized === 'succeeded' || normalized === 'completed') return 'green';
  if (normalized === 'running') return 'yellow';
  if (normalized === 'failed' || normalized === 'error') return 'red';
  if (normalized === 'ended' || normalized === 'stopped' || normalized === 'queued' || normalized === 'partial' || normalized === 'metadata' || normalized === 'skipped') return 'gray';
  switch (tone) {
    case 'success':
      return 'green';
    case 'attention':
      return 'yellow';
    case 'danger':
      return 'red';
    case 'neutral':
    default:
      return 'gray';
  }
}
import { HarnessIcon } from '../../agents/HarnessIcon.js';
import { TrajectoryEventRow } from '../components/TrajectoryEventRow.js';
import { JudgementSummary } from '../components/JudgementSummary.js';
import { MemoryDetailSkeleton } from '../components/MemoryListSkeleton.js';
import { TRAJECTORY_EVENT_PAGE_SIZE, useTrajectoryDetail } from '../runtime/useTrajectoryDetail.js';
import { formatDateRange } from '../model/time.js';
import { resolveTrajectoryStatus, trajectoryOutcome, trajectoryTitle } from '../model/trajectory-display.js';
import { formatMemoryAgentName } from '../model/agent-name.js';

export interface TrajectoryDetailScreenProps {
  trajectoryId: string;
  projectName?: string | null;
  onBack: () => void;
  onProcess?: (trajectoryId: string) => Promise<void>;
}

export function TrajectoryDetailScreen({
  trajectoryId,
  projectName,
  onBack,
  onProcess,
}: TrajectoryDetailScreenProps): React.JSX.Element {
  const { trajectory, events, hasMore, loading, loadingMore, error, moreError, loadMore } =
    useTrajectoryDetail(trajectoryId);
  const [expandedEventIds, setExpandedEventIds] = useState<Set<string>>(new Set());
  const [isProcessing, setIsProcessing] = useState(false);
  const [processError, setProcessError] = useState<string | null>(null);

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

  const handleProcess = async () => {
    if (!onProcess) return;
    try {
      setIsProcessing(true);
      setProcessError(null);
      await onProcess(trajectoryId);
    } catch (cause) {
      setProcessError(cause instanceof Error ? cause.message : 'Could not process this session.');
    } finally {
      setIsProcessing(false);
    }
  };

  if (loading && !trajectory) {
    return <MemoryDetailSkeleton />;
  }

  if (error || !trajectory) {
    return (
      <div className="py-8 text-center">
        <p className="type-caption text-danger">{error ?? 'Session not found'}</p>
        <button type="button" onClick={onBack} className="interactive-surface mt-4 type-button text-foreground">
          Go back
        </button>
      </div>
    );
  }

  const coverageLabel = trajectory.coverage === 'complete' ? 'Complete' : 'Partial';
  const outcome = resolveTrajectoryStatus(trajectory);
  const agentName = formatMemoryAgentName(trajectory.harness_id);

  return (
    <div className="flex flex-col gap-6">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1.5 self-start type-button text-muted-foreground transition-colors interactive-surface hover:text-foreground"
      >
        <Icon icon={BackGlyph} size="xsm" color="inherit" />
        Trajectories
      </button>

      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="mt-1">
            <HarnessIcon harnessId={trajectory.harness_id} label={agentName} size="lg" />
          </div>
          <div>
            <h1 className="type-display text-foreground">{trajectoryTitle(trajectory)}</h1>
            <p className="mt-1 type-caption text-muted-foreground">
              {projectName ? `${projectName} · ` : ''}
              {formatDateRange(trajectory.started_at, trajectory.ended_at)}
            </p>
          </div>
        </div>

        {onProcess && (
          <SettingsButton
            label="Process now"
            variant="secondary"
            onClick={() => void handleProcess()}
            busy={isProcessing}
          />
        )}
      </div>

      {processError ? <p role="alert" className="type-caption text-danger">{processError}</p> : null}

      <SettingsGroup title="Coverage">
        <SettingsRow
          title={coverageLabel}
          description={`${trajectory.visible_event_count} visible events`}
          control={(
            <Tooltip content={outcome.description} hasHoverIndication={false}>
              <span tabIndex={0} className="inline-flex shrink-0 outline-none">
                <Token
                  size="sm"
                  color={statusTokenColor(outcome.tone, outcome.label)}
                  label={outcome.label}
                  icon={outcome.tone === 'danger' || outcome.label.toLowerCase() === 'failed' || outcome.label.toLowerCase() === 'error'
                    ? <Icon icon={PriorityUrgentGlyph} size="xsm" color="inherit" />
                    : undefined}
                  className="shrink-0"
                />
              </span>
            </Tooltip>
          )}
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
        {moreError && (
          <div className="px-3.5 pb-2">
            <SettingsError message={moreError} />
          </div>
        )}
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
