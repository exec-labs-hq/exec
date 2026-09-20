export type ReviewScope = 'worktree' | 'plan' | 'plan-comment';

export interface ReviewRequest {
  scope: ReviewScope;
  context?: string;
}

export type ReviewDestination =
  | { kind: 'managed'; harnessId: string; modelId: string | null }
  | { kind: 'terminal'; agentId: string; agentName: string; icon: string; acceptsLaunchPrompt: boolean; modelId: 'native-default' };

const REVIEW_INSTRUCTION =
  'Check this work tree and the changes, the good status of this work tree. You may inspect .exec/ planning documents to understand what has been built, focusing review findings on repository codebase changes.';

/** The durable instruction every new review session receives. */
export function reviewPrompt(request: ReviewRequest): string {
  const context = request.context?.trim();
  const scope = request.scope === 'plan'
    ? 'Review the current plan in this worktree.'
    : request.scope === 'plan-comment'
      ? 'Review this plan comment thread.'
      : null;
  return [
    REVIEW_INSTRUCTION,
    'Use your review skill.',
    scope,
    context || null,
  ].filter((line): line is string => line !== null).join('\n\n');
}

export function reviewModalTitle(scope: ReviewScope): string {
  if (scope === 'plan') return 'Review plan';
  if (scope === 'plan-comment') return 'Send comment for review';
  return 'Review changes';
}
