import { Icon } from '@astryxdesign/core/Icon';
import { ChevronRightGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/HarnessIcon.js';
import { SettingsButton } from '../../settings/public.js';
import type { ChatProcessing } from '../model/chat-processing.js';
import { listProcessLabel, processingView } from '../model/processing-view.js';
import type { TrajectoryRecord } from '../model/types.js';
import { formatDuration, formatTimeOnly } from '../model/time.js';
import { sessionStatus, trajectoryTitle } from '../model/trajectory-display.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import { JudgementChips } from './JudgementChips.js';
import { ProcessingToken } from './ProcessingToken.js';
import { ProjectLabel } from './ProjectLabel.js';
import { SessionStats } from './SessionStats.js';

export interface TrajectoryRowProps {
  trajectory: TrajectoryRecord;
  /** Set only when the list spans projects: the project's name, or `null` when the chat has none. */
  projectName?: string | null;
  processing?: ChatProcessing;
  /** This chat's action is in flight. */
  pending?: boolean;
  /** Another chat's action is in flight; only one runs at a time. */
  disabled?: boolean;
  onClick: () => void;
  onProcess?: () => void;
}

export function TrajectoryRow({
  trajectory,
  projectName,
  processing,
  pending = false,
  disabled = false,
  onClick,
  onProcess,
}: TrajectoryRowProps): React.JSX.Element {
  const title = trajectoryTitle(trajectory);
  const agentName = formatMemoryAgentName(trajectory.harness_id);
  const duration = formatDuration(trajectory.started_at, trajectory.ended_at);
  const view = processing ? processingView(processing) : null;
  const processLabel = processing ? listProcessLabel(processing) : null;
  const inFlight = processing?.state === 'waiting' || processing?.state === 'processing';

  return (
    <div className="group relative flex min-w-0 items-center gap-3 px-3.5 py-3 transition-colors duration-(--duration-fast) interactive-surface has-[:focus-visible]:bg-overlay-hover">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/50">
        <HarnessIcon harnessId={trajectory.harness_id} label={agentName} size="md" />
      </div>
      <div className="min-w-0 flex-1">
        {/* The whole row is the open target; the title button stretches over it. */}
        <h3 className="min-w-0">
        <button
          type="button"
          onClick={onClick}
          title={`${title}\n${agentName} session ${trajectory.native_session_id}`}
          className="block w-full truncate text-left type-caption font-semibold text-foreground after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring forced-colors:focus-visible:after:outline"
        >
          {title}
        </button>
        </h3>
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5 type-hint normal-case tracking-normal text-muted-foreground">
          {projectName !== undefined && <ProjectLabel name={projectName} />}
          <SessionStats outcome={sessionStatus(trajectory)} eventCount={trajectory.visible_event_count} duration={duration} />
        </div>
      </div>

      <div className="relative z-10 flex shrink-0 items-center gap-2">
        {!inFlight ? <JudgementChips judgement={trajectory.judgement} recordedOutcome={trajectory.outcome} /> : null}
        {view ? <ProcessingToken view={view} explain /> : null}
        {processLabel && onProcess ? (
          <SettingsButton
            label={processLabel}
            ariaLabel={`${processLabel}: ${title}`}
            variant="quiet"
            busy={pending}
            disabled={disabled}
            onClick={onProcess}
          />
        ) : null}
        <span className="hidden w-16 text-right type-hint normal-case tracking-normal tabular-nums text-muted-foreground sm:inline">{formatTimeOnly(trajectory.started_at)}</span>
        <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </div>
    </div>
  );
}
