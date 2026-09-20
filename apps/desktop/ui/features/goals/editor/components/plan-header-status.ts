import type { DraftState, PublishState } from '../model/plan-status.js';

export interface PlanHeaderStatusSlot {
  text: string;
  tone: string;
  loading?: boolean;
  action?: { label: string; onClick: () => void };
}

/** Select exactly one status message for the Plan command bar. */
export function planHeaderStatusSlot(
  publish: PublishState,
  draft: DraftState,
  hasBinding: boolean,
  contentDrift: boolean,
  onRetryIndex: () => void,
): PlanHeaderStatusSlot | null {
  if (publish.kind === 'error') return { text: publish.message, tone: 'text-danger' };
  if (draft.kind === 'conflict') return { text: draft.message, tone: 'text-danger' };
  if (publish.kind === 'publishing') return { text: 'Confirming…', tone: 'text-muted-foreground' };
  if (publish.kind === 'index_pending') {
    return {
      text: 'Saved to disk · indexing pending',
      tone: 'text-warning',
      action: { label: 'Retry', onClick: onRetryIndex },
    };
  }
  if (draft.kind === 'saving') return { text: 'Saving', tone: 'text-muted-foreground', loading: true };
  if (draft.kind === 'saved') return { text: 'Saved', tone: 'text-muted-foreground' };
  if (publish.kind === 'confirmed') return { text: 'Confirmed', tone: 'text-success' };
  if (!hasBinding) return { text: 'Not connected to a workspace', tone: 'text-muted-foreground' };
  if (contentDrift) {
    return { text: 'Local draft differs from the confirmed plan', tone: 'text-muted-foreground' };
  }
  return null;
}
