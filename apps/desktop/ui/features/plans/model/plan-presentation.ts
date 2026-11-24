import { openFindingsLabel, type ReviewDigest } from '../../reviews/model-public.js';
import { planLaneTitle, type PlanBoardItem, type PlanFile } from './plan-board.js';

/** The tab id of the project overview in the plan drawer. */
export const OVERVIEW_TAB = 'overview';
/** The tab id of the plan's reviews. File tabs end in `.md`, so it never collides. */
export const REVIEWS_TAB = 'reviews';

const DEFAULT_KIND = 'feature';

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * The newest review when it was written at or after `plan.md`'s `updated:`
 * timestamp, or when a malformed header left `updatedAt` empty.
 */
export function currentReview(item: PlanBoardItem): ReviewDigest | null {
  const review = item.latestReview;
  if (review === null) return null;
  if (item.updatedAt === '' || review.reviewedAt >= item.updatedAt) return review;
  return null;
}

/** Opens Reviews when an in-review plan has a current report, else Overview. */
export function planDefaultTab(item: PlanBoardItem): string {
  return item.lane === 'reviewing' && currentReview(item) !== null ? REVIEWS_TAB : OVERVIEW_TAB;
}

/**
 * The only state a card states beyond its column: something needs a person.
 * Everything else is already said by the lane the card sits in.
 */
export function planAttention(item: PlanBoardItem): string | null {
  if (item.invalidReason !== null) return 'Invalid header';
  if (item.lane === 'planned') return 'Awaiting approval';
  return null;
}

/** `2 open findings` when the plan's current review has open findings, else null. */
export function planReviewAttention(item: PlanBoardItem): string | null {
  const review = currentReview(item);
  return review !== null && review.openCount > 0 ? openFindingsLabel(review.openCount) : null;
}

/** How loudly a plan's state reads: matches the Settings status tones. */
export type PlanTone = 'success' | 'attention' | 'neutral' | 'danger';

/** The state label and its tone, for a status pill. */
export function planState(item: PlanBoardItem): { label: string; tone: PlanTone } {
  if (item.invalidReason !== null) return { label: 'Invalid header', tone: 'danger' };
  if (item.lane === 'planned') return { label: 'Awaiting approval', tone: 'attention' };
  if (item.lane === 'done') return { label: 'Done', tone: 'success' };
  return { label: planLaneTitle(item.lane), tone: 'neutral' };
}

/** `Bug`, `Ideation`, or `Decision`. Null for the common case, Feature. */
export function planKindBadge(item: PlanBoardItem): string | null {
  return item.kind === DEFAULT_KIND ? null : capitalize(item.kind);
}

/** The drawer subtitle as parts, so the view can lay them out rather than join them with punctuation. */
export function planMeta(item: PlanBoardItem): { id: string; kind: string; status: { label: string; tone: PlanTone } } {
  return { id: item.id, kind: capitalize(item.kind), status: planState(item) };
}

/** One sentence on what happens next, for the overview status row. */
export function planNextStep(item: PlanBoardItem): string {
  if (item.invalidReason !== null) return 'Fix the header in plan.md to move this plan.';
  switch (item.lane) {
    case 'drafting': return 'The agent is still drafting this plan.';
    case 'planned': return item.threadId === null
      ? 'To approve, set the status to "approved" in plan.md in the repository.'
      : 'Reply "approved" in chat to start building.';
    case 'approved': return 'Approved and ready to start.';
    case 'building': return item.checklistTotal > 0
      ? `${item.checklistDone} of ${item.checklistTotal} checklist items done.`
      : 'The agent is building this plan.';
    case 'reviewing': return currentReview(item) === null
      ? 'Work is ready for review.'
      : 'Read the latest report in Reviews.';
    case 'done': return 'This plan is done.';
  }
}

/** `Tech PRD 1 · Port config`, or just `Plan`. */
export function planFileTitle(file: PlanFile): string {
  return file.topic === null ? file.label : `${file.label} · ${file.topic}`;
}

export interface PlanTab {
  /** `overview` or a file name. */
  id: string;
  label: string;
  /** Full file name for the tooltip. */
  hint: string | null;
  /** Open findings to show beside the label, or null. */
  count: number | null;
}

/** The project overview, one tab per plan file, then Reviews once the plan has one. */
export function planTabs(item: PlanBoardItem): PlanTab[] {
  const freshReview = currentReview(item);
  return [
    { id: OVERVIEW_TAB, label: 'Overview', hint: null, count: null },
    ...item.files.map((file) => ({ id: file.name, label: file.label, hint: file.name, count: null })),
    ...(item.latestReview === null
      ? []
      : [{ id: REVIEWS_TAB, label: 'Reviews', hint: null, count: freshReview !== null && freshReview.openCount > 0 ? freshReview.openCount : null }]),
  ];
}

/** The plan file "Open in editor" opens from a tab: that file, or plan.md. */
export function planEditorFile(item: PlanBoardItem, tab: string): string {
  if (tab !== OVERVIEW_TAB && item.files.some((file) => file.name === tab)) return tab;
  return 'plan.md';
}

/** Whole percent of checklist items done, 0 when there are none. */
export function planProgress(done: number, total: number): number {
  return total === 0 ? 0 : Math.round((Math.min(done, total) / total) * 100);
}
