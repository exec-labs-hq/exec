import type { SemanticTokenTone } from '../../../../components/SemanticToken.js';
import type { GitWorkspaceFile } from '../../../../platform/tauri/git/source-control-types.js';
import { isConflicted, isUntracked } from './files.js';

/** Formats enum or snake_case tokens into clean sentence case (only first letter capitalized). */
export function sentenceCase(raw: string): string {
  const cleaned = raw.replace(/[_-]+/g, ' ').trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export function splitFilePath(path: string): { name: string; directory: string } {
  const index = path.lastIndexOf('/');
  if (index < 0) return { name: path, directory: '' };
  return {
    name: path.slice(index + 1),
    directory: path.slice(0, index),
  };
}

export interface FileStatusBadge {
  code: string;
  label: string;
  toneClass: string;
}

export function describeFileStatus(
  file: GitWorkspaceFile,
  staged: boolean,
  conflicted: boolean,
): FileStatusBadge {
  if (conflicted || isConflicted(file)) {
    return { code: 'U', label: 'Conflicted', toneClass: 'bg-danger/15 text-danger' };
  }
  if (!staged && isUntracked(file)) {
    return { code: 'U', label: 'Untracked', toneClass: 'bg-success/15 text-success' };
  }
  const raw = (staged ? file.indexStatus : file.worktreeStatus).trim() || 'M';
  switch (raw) {
    case 'A':
      return { code: 'A', label: 'Added', toneClass: 'bg-success/15 text-success' };
    case 'D':
      return { code: 'D', label: 'Deleted', toneClass: 'bg-danger/15 text-danger' };
    case 'R':
      return { code: 'R', label: 'Renamed', toneClass: 'bg-primary/15 text-primary' };
    case 'C':
      return { code: 'C', label: 'Copied', toneClass: 'bg-primary/15 text-primary' };
    default:
      return { code: 'M', label: 'Modified', toneClass: 'bg-warning/15 text-warning' };
  }
}

export function formatOperationTitle(operation: 'merge' | 'rebase' | 'cherry-pick'): string {
  if (operation === 'cherry-pick') return 'Cherry-pick in progress';
  return `${sentenceCase(operation)} in progress`;
}

export function formatReviewDecision(decision: string): string {
  const normalized = decision.trim().toUpperCase();
  if (normalized === 'APPROVED') return 'Approved';
  if (normalized === 'CHANGES_REQUESTED') return 'Changes requested';
  if (normalized === 'REVIEW_REQUIRED') return 'Review required';
  return sentenceCase(decision) || 'Awaiting review';
}

export function formatMergeableState(mergeable: string): string {
  const normalized = mergeable.trim().toUpperCase();
  if (normalized === 'MERGEABLE') return 'Ready to merge';
  if (normalized === 'CONFLICTING') return 'Has conflicts';
  if (normalized === 'UNKNOWN') return 'Checking merge status';
  return sentenceCase(mergeable) || 'Merge status pending';
}

export function formatCheckState(state: string): { label: string; tone: SemanticTokenTone } {
  const upper = state.trim().toUpperCase();
  if (upper === 'SUCCESS') return { label: 'Passed', tone: 'success' };
  if (upper === 'SKIPPED') return { label: 'Skipped', tone: 'neutral' };
  if (upper === 'NEUTRAL') return { label: 'Neutral', tone: 'neutral' };
  if (['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED'].includes(upper)) {
    return { label: sentenceCase(upper), tone: 'danger' };
  }
  if (['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING', 'REQUESTED'].includes(upper)) {
    return { label: sentenceCase(upper), tone: 'active' };
  }
  return { label: sentenceCase(state) || 'Pending', tone: 'active' };
}

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

/** Formats an ISO date string into an editorial label (e.g. "Nov 19" or "Nov 19, 2025"). */
export function formatCommitDate(
  raw: string,
  currentYear = new Date().getUTCFullYear(),
): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim());
  if (!match) return raw.trim();
  const year = Number(match[1]);
  const month = MONTHS[Number(match[2]) - 1];
  const day = Number(match[3]);
  if (!month || !day) return raw.trim();
  return year === currentYear ? `${month} ${day}` : `${month} ${day}, ${year}`;
}

export function authorInitial(author: string): string {
  const trimmed = author.trim();
  return trimmed ? trimmed.charAt(0).toUpperCase() : '?';
}
