/**
 * The roster of one agent's children, read a page at a time.
 *
 * A lead with many children never ships them all: past a dozen it shows one
 * digest row per state and pages the rest on demand.
 */
export interface RosterRow {
  workerId: string;
  path: string;
  role: string;
  roleSource: 'builtin' | 'settings' | 'adhoc';
  savedRoleId: string | null;
  title: string;
  state: string;
  depth: number;
  isolation: 'shared' | 'worktree';
  worktreeId: string | null;
  portOffset: number | null;
  baseCommitSha: string | null;
  resultCommitSha: string | null;
  promoted: boolean;
  activity: string | null;
  openQuestions: number;
  unread: number;
}

export interface DigestRow {
  state: string;
  count: number;
  sample: string[];
}

/** Where the last page ended: when it was made, then its id. */
export type PageCursor = readonly [number, string];

export interface ChildrenPage {
  children: RosterRow[];
  digest: DigestRow[];
  page: PageCursor | null;
  hasMore: boolean;
  omittedRosterRows: number;
  /** How many more items the Run may accept. At zero the lead needs a person to allow more. */
  budgetLeft: number;
}

/** A lead with more children than this is shown as digest rows. */
export const DIGEST_THRESHOLD = 12;

/** `done 120`, the words of one digest row. */
export const digestLabel = (row: DigestRow): string => `${row.state} ${row.count}`;
