import {
  wireArray as array,
  wireCount as count,
  wireFlag as flag,
  wireNullableText as nullableText,
  wireOneOf as oneOf,
  wireRecord as record,
  wireText as text,
} from '../../../platform/tauri/wire.js';
import { decodeReviewDigest, type ReviewDigest } from '../../reviews/model-public.js';

export type PlanLane = 'drafting' | 'planned' | 'approved' | 'building' | 'reviewing' | 'done';
export type PlanKind = 'feature' | 'bug' | 'ideation' | 'decision';

export interface PlanChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface PlanChecklist {
  done: number;
  total: number;
  items: PlanChecklistItem[];
}

export interface PlanFile {
  /** `technical-prd-01-port-config.md` */
  name: string;
  /** `Plan`, `Request`, `Tech PRD 1`, `Design PRD 1`, or `Decision`. */
  label: string;
  /** The file's slug in words, `Port config`, or null for plan and request. */
  topic: string | null;
  kind: string;
  /** Null for `request.md` and for a file whose header is invalid. */
  status: string | null;
  /** Changes whenever the file does, so an open reader knows to reload. */
  revision: string;
  checklist: PlanChecklist | null;
}

/** One plan folder. No field holds a path, worktree, or branch. */
export interface PlanBoardItem {
  folder: string;
  id: string;
  kind: PlanKind;
  lane: PlanLane;
  invalidReason: string | null;
  title: string;
  summary: string;
  updatedAt: string;
  /** The chat that wrote this plan, or null. */
  threadId: string | null;
  /** The harness of the chat that first wrote this plan, or null. */
  authorHarnessId: string | null;
  /** The chat whose worktree holds the copy shown, where "Open in editor" opens it. */
  workspaceThreadId: string | null;
  checklistDone: number;
  checklistTotal: number;
  files: PlanFile[];
  /** The newest review that names this plan, or null. */
  latestReview: ReviewDigest | null;
}

export interface PlanBoard {
  projectName: string;
  items: PlanBoardItem[];
  truncated: boolean;
}

export interface PlanBoardColumn {
  id: PlanLane;
  title: string;
  empty: string;
}

/** The width of one board lane, unchanged from the run board. */
export const PLAN_BOARD_COLUMN_WIDTH = 316;

export const PLAN_BOARD_COLUMNS: readonly PlanBoardColumn[] = [
  { id: 'drafting', title: 'Drafting', empty: 'Nothing drafting.' },
  { id: 'planned', title: 'Planned', empty: 'Nothing planned.' },
  { id: 'approved', title: 'To do', empty: 'No plans ready to start.' },
  { id: 'building', title: 'Building', empty: 'Nothing building.' },
  { id: 'reviewing', title: 'In review', empty: 'No plans awaiting review.' },
  { id: 'done', title: 'Done', empty: 'Nothing done yet.' },
];

const LANES = PLAN_BOARD_COLUMNS.map((column) => column.id);
const KINDS: readonly PlanKind[] = ['feature', 'bug', 'ideation', 'decision'];

/** Group by lane, keeping the server order (newest first) inside each lane. */
export function groupPlansByLane(items: readonly PlanBoardItem[]): Record<PlanLane, PlanBoardItem[]> {
  const grouped: Record<PlanLane, PlanBoardItem[]> = {
    drafting: [], planned: [], approved: [], building: [], reviewing: [], done: [],
  };
  for (const item of items) grouped[item.lane].push(item);
  return grouped;
}

export function planLaneTitle(lane: PlanLane): string {
  return PLAN_BOARD_COLUMNS.find((column) => column.id === lane)?.title ?? lane;
}

export function decodePlanBoard(value: unknown): PlanBoard {
  const board = record(value, 'Plan board response');
  return {
    projectName: text(board.project_name, 'project_name'),
    items: array(board.items, 'items').map(decodeItem),
    truncated: flag(board.truncated, 'truncated'),
  };
}

function decodeItem(value: unknown): PlanBoardItem {
  const item = record(value, 'Plan');
  return {
    folder: text(item.folder, 'folder'),
    id: text(item.id, 'id'),
    kind: oneOf(item.kind, KINDS, 'kind'),
    lane: oneOf(item.lane, LANES, 'lane'),
    invalidReason: nullableText(item.invalid_reason, 'invalid_reason'),
    title: text(item.title, 'title'),
    summary: text(item.summary, 'summary'),
    updatedAt: text(item.updated_at, 'updated_at'),
    threadId: nullableText(item.thread_id, 'thread_id'),
    authorHarnessId: nullableText(item.author_harness_id, 'author_harness_id'),
    workspaceThreadId: nullableText(item.workspace_thread_id, 'workspace_thread_id'),
    checklistDone: count(item.checklist_done, 'checklist_done'),
    checklistTotal: count(item.checklist_total, 'checklist_total'),
    files: array(item.files, 'files').map(decodeFile),
    latestReview: item.latest_review === null || item.latest_review === undefined
      ? null
      : decodeReviewDigest(item.latest_review),
  };
}

function decodeFile(value: unknown): PlanFile {
  const file = record(value, 'Plan file');
  return {
    name: text(file.name, 'name'),
    label: text(file.label, 'label'),
    topic: nullableText(file.topic, 'topic'),
    kind: text(file.kind, 'kind'),
    status: nullableText(file.status, 'status'),
    revision: text(file.revision, 'revision'),
    checklist: file.checklist === null || file.checklist === undefined ? null : decodeChecklist(file.checklist),
  };
}

function decodeChecklist(value: unknown): PlanChecklist {
  const list = record(value, 'Plan checklist');
  return {
    done: count(list.done, 'done'),
    total: count(list.total, 'total'),
    items: array(list.items, 'items').map((entry) => {
      const item = record(entry, 'Plan checklist item');
      return { id: text(item.id, 'id'), text: text(item.text, 'text'), done: flag(item.done, 'done') };
    }),
  };
}
