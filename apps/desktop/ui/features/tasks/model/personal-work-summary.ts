import type { PersonalWorkRow } from './personal-types.js';

/** More than this many rows collapse behind a summary. */
export const COLLAPSE_AFTER = 4;

function bucket(row: PersonalWorkRow): string {
  if (row.needsAnswer) return 'needs you';
  if (row.tone === 'active') return 'working';
  if (row.label === 'Queued' || row.label.startsWith('Waiting')) return 'waiting';
  // Only a verified Ready is ready: partial and report-less work keep their own wording.
  if (row.label === 'Ready') return 'ready';
  if (row.label === 'Partly finished') return 'partly finished';
  if (row.label === 'Finished without a report') return 'finished without a report';
  return 'stopped or failed';
}

/** For example "3 working, 1 needs you". */
export function personalWorkSummary(rows: readonly PersonalWorkRow[]): string {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(bucket(row), (counts.get(bucket(row)) ?? 0) + 1);
  return ['needs you', 'working', 'waiting', 'ready', 'partly finished', 'finished without a report', 'stopped or failed']
    .filter((name) => counts.has(name)).map((name) => `${counts.get(name)} ${name}`).join(', ');
}

/** Rows that must stay visible while collapsed: anything waiting on the person. */
export function isPinnedRow(row: PersonalWorkRow): boolean {
  return row.needsAnswer;
}
