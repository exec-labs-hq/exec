import { Icon } from '@astryxdesign/core/Icon';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { ChevronRightGlyph, PriorityUrgentGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/HarnessIcon.js';
import { SettingsButton, type SettingsStatusTone } from '../../settings/public.js';
import type { TrajectoryRecord } from '../model/types.js';
import type { ProcessingState } from '../model/processing.js';
import { formatDuration, formatTimeOnly } from '../model/time.js';
import { resolveTrajectoryStatus, trajectoryTitle } from '../model/trajectory-display.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import { JudgementChips } from './JudgementChips.js';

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

export interface TrajectoryRowProps {
  trajectory: TrajectoryRecord;
  projectName?: string | null;
  processingState?: ProcessingState | null;
  onClick: () => void;
  onProcess?: () => void;
}

export function TrajectoryRow({
  trajectory,
  projectName,
  processingState,
  onClick,
  onProcess,
}: TrajectoryRowProps): React.JSX.Element {
  const status = resolveTrajectoryStatus(trajectory);
  const title = trajectoryTitle(trajectory);
  const agentName = formatMemoryAgentName(trajectory.harness_id);
  const duration = formatDuration(trajectory.started_at, trajectory.ended_at);
  const time = formatTimeOnly(trajectory.started_at);

  const metaParts: string[] = [];
  if (projectName) metaParts.push(projectName);
  metaParts.push(
    `${trajectory.visible_event_count} ${
      trajectory.visible_event_count === 1 ? 'visible event' : 'visible events'
    }`,
  );
  if (duration) metaParts.push(duration);

  const queue = processingState === 'queued'
    ? { label: 'Queued', tone: 'neutral' as const }
    : processingState === 'running'
      ? { label: 'Running', tone: 'attention' as const }
      : processingState
        ? { label: 'Error', tone: 'danger' as const }
        : null;

  const activeLabel = queue?.label ?? status.label;
  const activeTone = queue?.tone ?? status.tone;
  const isError = activeTone === 'danger'
    || activeLabel.toLowerCase() === 'failed'
    || activeLabel.toLowerCase() === 'error';

  return (
    <div className="group relative flex min-w-0 items-center gap-3 px-3 py-2.5 transition-colors duration-(--duration-fast) interactive-surface has-[:focus-visible]:bg-overlay-hover">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-border/50 bg-muted/50">
        <HarnessIcon harnessId={trajectory.harness_id} label={agentName} size="md" />
      </div>
      <div className="min-w-0 flex-1">
        {/* The whole row is the open target; the title button stretches over it. */}
        <h3 className="min-w-0">
        <button
          type="button"
          onClick={onClick}
          title={`${title}\n${agentName} session ${trajectory.native_session_id}`}
          className="block w-full truncate text-left text-sm font-medium tracking-tight text-foreground after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring forced-colors:focus-visible:after:outline"
        >
          {title}
        </button>
        </h3>
        <p className="mt-0.5 truncate text-xs text-muted-foreground/80">{metaParts.join(' · ')}</p>
      </div>

      <div className="relative z-10 flex shrink-0 items-center gap-2.5">
        <span className="hidden w-[4.5rem] text-right text-xs tabular-nums text-muted-foreground/70 sm:inline">{time}</span>
        {!queue ? <JudgementChips judgement={trajectory.judgement} recordedOutcome={trajectory.outcome} /> : null}
        {status.description && !queue ? (
          <Tooltip content={status.description} hasHoverIndication={false}>
            <span tabIndex={0} className="inline-flex shrink-0 outline-none">
              <Token
                size="sm"
                color={statusTokenColor(activeTone, activeLabel)}
                label={activeLabel}
                icon={isError ? <Icon icon={PriorityUrgentGlyph} size="xsm" color="inherit" /> : undefined}
                className="shrink-0"
              />
            </span>
          </Tooltip>
        ) : (
          <span className="inline-flex shrink-0">
            <Token
              size="sm"
              color={statusTokenColor(activeTone, activeLabel)}
              label={activeLabel}
              icon={isError ? <Icon icon={PriorityUrgentGlyph} size="xsm" color="inherit" /> : undefined}
              className="shrink-0"
            />
          </span>
        )}
        {onProcess && !queue ? (
          <SettingsButton label="Process" ariaLabel={`Process now: ${title}`} variant="quiet" onClick={onProcess} />
        ) : null}
        <span className="text-muted-foreground/60 transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </div>
    </div>
  );
}
