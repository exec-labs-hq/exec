/** The fixed destinations in the right workspace rail. */
export type WorkspaceRailTab = 'all' | 'changes' | 'sessions' | 'plan';

/** Review is a Changes submode, never a separate rail destination. */
export type WorkspaceRailChangesView = 'files' | 'ai_review';

export function workspaceReviewCommentCountLabel(count: number): string {
  return `${count} AI review comment${count === 1 ? '' : 's'}`;
}
