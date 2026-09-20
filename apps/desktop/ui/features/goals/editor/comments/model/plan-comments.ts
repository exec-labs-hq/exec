/** Pure Plan comment-thread projection shared by the editor and disk notes. */
import type { PlanComment } from '../../../model/contracts.js';

export type CommentFilter = 'open' | 'resolved' | 'all';

/** One root comment with its replies, ready to render. */
export interface CommentThread {
  root: PlanComment;
  replies: PlanComment[];
  isResolved: boolean;
}

const byCreatedAt = (a: PlanComment, b: PlanComment): number => {
  const difference = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (difference !== 0) return difference;
  // This is a committed projection, so the tie-break cannot depend on locale.
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/** Build every human thread oldest first, with replies in written order. */
export function buildThreads(comments: PlanComment[]): CommentThread[] {
  const human = comments.filter((comment) => comment.source === 'human');
  const roots = human.filter((comment) => !comment.parentCommentId).sort(byCreatedAt);
  const repliesByRoot = new Map<string, PlanComment[]>();
  for (const comment of human) {
    if (!comment.parentCommentId) continue;
    const siblings = repliesByRoot.get(comment.parentCommentId);
    if (siblings) siblings.push(comment);
    else repliesByRoot.set(comment.parentCommentId, [comment]);
  }
  return roots.map((root) => ({
    root,
    replies: (repliesByRoot.get(root.id) ?? []).sort(byCreatedAt),
    isResolved: root.state === 'resolved',
  }));
}

/** Apply the rail's Open / Resolved / All filter. */
export function filterThreads(threads: CommentThread[], filter: CommentFilter): CommentThread[] {
  if (filter === 'all') return threads;
  return threads.filter((thread) => thread.isResolved === (filter === 'resolved'));
}

/** How many threads are still open, for the rail header. */
export function openThreadCount(threads: CommentThread[]): number {
  return threads.filter((thread) => !thread.isResolved).length;
}

/** Render a thread as prompt text, preserving every comment and attribution. */
export function threadAsPrompt(
  thread: CommentThread,
  displayNameOf: (userId: string | undefined) => string,
): string {
  return [thread.root, ...thread.replies]
    .map((comment) => `${displayNameOf(comment.authorUserId)}: ${comment.body.trim()}`)
    .join('\n');
}
