import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import { openDiffTab, updateDiffTabById } from '../../../entities/workspace-tab/model/diff-tabs.js';
import { openReviewFindingTab } from '../../../entities/workspace-tab/model/review-finding-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { ReviewFindingContext } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceReviewComment, WorkspaceReviewFindingGroup } from '../../../entities/workspace/model/review.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { reviewWorkspaceFindingView } from '../api.js';

interface ReviewFindingOpenRequest {
  threadId: string;
  batchId: string;
  reviewedTreeOid: string;
  comment: WorkspaceReviewComment;
  group: WorkspaceReviewFindingGroup;
}

interface UseOpenReviewFindingOptions {
  activeThread: Thread | null;
  activeThreadIdRef: MutableRefObject<string | null>;
  reviewFindingRequestId: MutableRefObject<number>;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

/** Opens only the immutable source snapshot captured by the selected review. */
export function useOpenReviewFinding({
  activeThread,
  activeThreadIdRef,
  reviewFindingRequestId,
  setRouteDirect,
  setWorkspaceTabs,
}: UseOpenReviewFindingOptions): {
  openWorkspaceReviewFinding: (request: ReviewFindingOpenRequest) => Promise<void>;
} {
  const openWorkspaceReviewFinding = useCallback(async (
    request: ReviewFindingOpenRequest,
  ): Promise<void> => {
    const requestId = reviewFindingRequestId.current + 1;
    reviewFindingRequestId.current = requestId;
    const view = await reviewWorkspaceFindingView(request.batchId, request.comment.id);
    if (requestId !== reviewFindingRequestId.current || request.threadId !== activeThreadIdRef.current) return;
    if (!activeThread || activeThread.id !== request.threadId) return;

    const finding: ReviewFindingContext = {
      comment: request.comment,
      group: request.group,
      reviewedTreeOid: request.reviewedTreeOid,
      currentTreeOid: view.currentTreeOid,
    };
    if (view.kind === 'diff') {
      const path = `${activeThread.worktreePath}/${view.change.path}`;
      const name = view.change.path.split('/').at(-1) ?? view.change.path;
      setWorkspaceTabs((current) => {
        const opened = openDiffTab(current, {
          name,
          path,
          relPath: view.change.path,
          worktreePath: activeThread.worktreePath,
          reviewFinding: finding,
        });
        const tab = opened.tabs.find(
          (item) => item.kind === 'diff'
            && (item.reviewFinding?.group?.id ?? item.reviewFinding?.comment.id) === request.group.id,
        );
        return tab && tab.kind === 'diff'
          ? updateDiffTabById(opened, tab.id, {
            original: view.original,
            content: view.modified,
            savedContent: view.modified,
            language: view.language,
            dirty: false,
            error: null,
            hasErrors: false,
            mode: 'diff',
            reviewFinding: finding,
          })
          : opened;
      });
    } else {
      setWorkspaceTabs((current) => openReviewFindingTab(current, {
        title: request.comment.path?.split('/').at(-1) ?? request.comment.title,
        finding,
      }));
    }
    setRouteDirect('live');
  }, [activeThread, activeThreadIdRef, reviewFindingRequestId, setRouteDirect, setWorkspaceTabs]);

  return { openWorkspaceReviewFinding };
}
