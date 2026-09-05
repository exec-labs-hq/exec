/**
 * Comment threads, as data.
 *
 * The API returns one flat list of comments, oldest first, where a reply is a
 * comment with a parent. Assembling that into threads is pure work, so it lives
 * here rather than inside a component: the rail, the disk projection, and every
 * test read the same threads from the same function.
 *
 * Depth is one by construction. The API refuses a reply to a reply, and this
 * module refuses to build one, so neither side is the only thing standing
 * between a person and a tree nobody agreed to read.
 */
import type { PlanComment } from '../../../shared/plan-types.js';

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
  // Identical timestamps are ordinary at millisecond resolution, so the id is
  // the tie-break that makes this order total and therefore reproducible.
  //
  // Compared by code point, never by locale. `localeCompare` orders `I` and `i`
  // differently under en-US and tr-TR, and both are legal in an id, so a
  // committed file would differ between two machines that hold the same data.
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/**
 * Build every human thread on a plan, oldest first, replies in the order they
 * were written.
 *
 * AI review comments are excluded: they carry a severity and an action, live in
 * their own rail group, and were never part of this conversation. A reply whose
 * root is missing is dropped rather than promoted to a root, because showing a
 * fragment as if it were the question would misrepresent what was said.
 */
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

/** How many threads are still open, for the rail's header count. */
export function openThreadCount(threads: CommentThread[]): number {
  return threads.filter((thread) => !thread.isResolved).length;
}

/**
 * Render a thread as the prompt text for an agent turn.
 *
 * Everything said is included verbatim and attributed, because the person about
 * to press Send is entitled to see exactly what the agent will be told. Nothing
 * here instructs the agent; the turn's own prompt owns that.
 */
export function threadAsPrompt(
  thread: CommentThread,
  displayNameOf: (userId: string | undefined) => string,
): string {
  return [thread.root, ...thread.replies]
    .map((comment) => `${displayNameOf(comment.authorUserId)}: ${comment.body.trim()}`)
    .join('\n');
}
