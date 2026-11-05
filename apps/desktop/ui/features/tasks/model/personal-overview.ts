import type { PersonalContent, PersonalTone } from './personal-types.js';
import { personalWorkSummary } from './personal-work-summary.js';

/** One delegated worker as the overview sidebar lists it. Ids and plain words only. */
export interface OverviewWork {
  readonly workerId: string;
  readonly title: string;
  readonly harnessId: string | null;
  readonly label: string;
  readonly tone: PersonalTone;
  readonly depth: number;
  /** The first open question, when the worker is waiting on the person. */
  readonly ask: string | null;
}

export interface PersonalOverview {
  /** Workers waiting on the person, so the sidebar can lead with them. */
  readonly needsYou: readonly OverviewWork[];
  readonly work: readonly OverviewWork[];
  /** For example "2 working, 1 ready". Empty when there is no work. */
  readonly summary: string;
}

export const EMPTY_OVERVIEW: PersonalOverview = { needsYou: [], work: [], summary: '' };

/** The task's live work, read from the same projection the chat renders so the two never disagree. */
export function personalOverview(content: readonly PersonalContent[]): PersonalOverview {
  const rows = content.flatMap((entry) => (entry.kind === 'work' ? entry.rows : []));
  if (rows.length === 0) return EMPTY_OVERVIEW;
  const work = rows.map((row): OverviewWork => ({
    workerId: row.workerId, title: row.title, harnessId: row.harnessId ?? null, label: row.label, tone: row.tone, depth: row.depth,
    ask: row.needsAnswer ? row.questions[0]?.text ?? null : null,
  }));
  const needsYou = rows.flatMap((row, index) => (row.needsAnswer ? [work[index]!] : []));
  return { needsYou, work, summary: personalWorkSummary(rows) };
}

/** Equal overviews have equal keys, so a streaming chat does not re-render the sidebar. */
export function overviewKey(overview: PersonalOverview): string {
  return JSON.stringify(overview.work);
}
