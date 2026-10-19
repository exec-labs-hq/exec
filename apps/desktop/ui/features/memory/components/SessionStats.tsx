import { Icon } from '@astryxdesign/core/Icon';
import { ActivityGlyph, ClockGlyph } from '../../../components/icons/index.js';
import type { SettingsStatusTone } from '../../settings/public.js';
import type { TrajectoryOutcomeView } from '../model/trajectory-display.js';

/** Paint for the outcome dot. Only the unusual outcomes get colour, so a long list stays calm. */
const DOT: Record<SettingsStatusTone, string> = {
  success: 'bg-success',
  attention: 'bg-warning',
  danger: 'bg-danger',
  neutral: 'bg-muted-foreground/50',
};

const PILL =
  'inline-flex h-5 shrink-0 items-center gap-1 rounded-compact-control border border-border/60 bg-muted/55 px-1.5 type-hint normal-case tracking-normal text-muted-foreground';

export interface SessionStatsProps {
  outcome: TrajectoryOutcomeView;
  eventCount: number;
  /** Already formatted, such as "5m". Left out when the session has no end. */
  duration: string | null;
}

/**
 * How a session went and how big it was, as compact icon pills matching the project pill
 * beside them: outcome with status dot, elapsed duration, and visible event count.
 */
export function SessionStats({ outcome, eventCount, duration }: SessionStatsProps): React.JSX.Element {
  const isDanger = outcome.tone === 'danger';
  return (
    <p className="inline-flex min-w-0 flex-wrap items-center gap-1.5 whitespace-nowrap type-hint normal-case tracking-normal text-muted-foreground">
      <span
        className={
          isDanger
            ? 'inline-flex h-5 shrink-0 items-center gap-1.5 rounded-compact-control border border-danger/25 bg-danger/10 px-1.5 type-hint normal-case tracking-normal font-medium text-danger'
            : `${PILL} gap-1.5 font-medium text-foreground/85`
        }
        title={outcome.description}
      >
        <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${DOT[outcome.tone]}`} />
        <span className={isDanger ? 'text-danger' : undefined}>{outcome.label}</span>
      </span>
      {duration ? (
        <span className={`${PILL} tabular-nums`} title="How long the session ran">
          <Icon icon={ClockGlyph} size="xsm" color="inherit" />
          {duration}
        </span>
      ) : null}
      <span className={`${PILL} min-w-0 truncate tabular-nums`} title="Messages and actions in the session timeline">
        <Icon icon={ActivityGlyph} size="xsm" color="inherit" />
        {eventCount} {eventCount === 1 ? 'event' : 'events'}
      </span>
    </p>
  );
}
