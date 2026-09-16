import { createWorkspaceTabId } from './id.js';
import type { WorkspaceTabsState } from './state.js';
import type { ReviewFindingContext, ReviewFindingWorkspaceTab } from './types.js';

export function reviewFindingIdentity(finding: ReviewFindingContext): string {
  return finding.group?.id ?? finding.comment.id;
}

/**
 * Open a detail-only finding once. Findings without a path never masquerade as
 * a file, and re-opening one refreshes its current-tree staleness projection.
 */
export function openReviewFindingTab(
  state: WorkspaceTabsState,
  input: { title: string; finding: ReviewFindingContext },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab) => tab.kind === 'review-finding' && reviewFindingIdentity(tab.finding) === reviewFindingIdentity(input.finding),
  );
  if (existing) {
    return {
      tabs: state.tabs.map((tab) => tab.id === existing.id ? { ...tab, finding: input.finding } : tab),
      activeId: existing.id,
    };
  }
  const tab: ReviewFindingWorkspaceTab = {
    id: createWorkspaceTabId('review-finding'),
    kind: 'review-finding',
    title: input.title,
    finding: input.finding,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}
