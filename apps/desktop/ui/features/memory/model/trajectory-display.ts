import type { SettingsStatusTone } from '../../settings/public.js';
import { formatMemoryAgentName } from './agent-name.js';
import type { TrajectoryRecord } from './types.js';

export interface TrajectoryOutcomeView {
  label: string;
  tone: SettingsStatusTone;
  /** Plain explanation for the status, used as its tooltip. */
  description: string;
}

type TitleFields = Pick<TrajectoryRecord, 'title' | 'summary' | 'harness_id' | 'native_session_id'>;

/** Ingest names sessions `<harness> session <native id>` until a better title exists. */
function isGeneratedTitle({ title, harness_id }: TitleFields): boolean {
  return title.trim() === '' || title.startsWith(`${harness_id} session `);
}

/** The title a person sees and searches: their request, then a real title, then the agent. */
export function trajectoryTitle(trajectory: TitleFields): string {
  const summary = trajectory.summary?.trim();
  if (summary) return summary;
  if (!isGeneratedTitle(trajectory)) return trajectory.title;
  return `${formatMemoryAgentName(trajectory.harness_id)} session`;
}

const OUTCOMES: ReadonlyArray<{ values: readonly string[]; view: TrajectoryOutcomeView }> = [
  {
    values: ['success', 'succeeded'],
    view: { label: 'Succeeded', tone: 'success', description: 'The agent reported that the task succeeded.' },
  },
  {
    values: ['completed', 'complete', 'done', 'ok'],
    view: { label: 'Completed', tone: 'success', description: 'The session ended normally.' },
  },
  {
    values: ['failure', 'failed', 'error'],
    view: { label: 'Failed', tone: 'danger', description: 'The session ended with an error.' },
  },
  {
    values: ['cancelled', 'canceled', 'aborted', 'interrupted'],
    view: { label: 'Stopped', tone: 'neutral', description: 'The session was stopped before it finished.' },
  },
  {
    values: ['running', 'in_progress', 'started'],
    view: { label: 'Running', tone: 'attention', description: 'The session had not ended at the last sync.' },
  },
];

const NOT_REPORTED: TrajectoryOutcomeView = {
  label: 'Ended',
  tone: 'neutral',
  description: 'This agent did not record how the session ended.',
};

/** Maps each agent's own outcome words onto one honest vocabulary. */
export function trajectoryOutcome(outcome: string): TrajectoryOutcomeView {
  const value = outcome.trim().toLowerCase();
  return OUTCOMES.find((entry) => entry.values.includes(value))?.view ?? NOT_REPORTED;
}

/** How the session itself ended, or how much of it was collected. Processing state lives elsewhere. */
export function sessionStatus(trajectory: Pick<TrajectoryRecord, 'coverage' | 'outcome'>): TrajectoryOutcomeView {
  if (trajectory.coverage === 'partial') {
    return { label: 'Partial', tone: 'attention', description: 'Only part of this session was collected.' };
  }
  if (trajectory.coverage === 'metadata_only') {
    return { label: 'Metadata', tone: 'neutral', description: 'Only session details were collected, not messages.' };
  }
  return trajectoryOutcome(trajectory.outcome);
}
