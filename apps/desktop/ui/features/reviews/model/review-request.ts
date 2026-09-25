export type ReviewScope = 'worktree';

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
  return [
    REVIEW_INSTRUCTION,
    'Use your review skill.',
  ].join('\n\n');
}

export function reviewModalTitle(scope: ReviewScope): string {
  return 'Review changes';
}
