import { useCallback, useEffect, useState } from 'react';

import type { WorkspaceReviewComment } from '../../../entities/workspace/model/review.js';
import { on } from '../../../platform/tauri/events.js';
import {
  reviewCurrentTree,
  reviewListWorkspaceBatches,
  reviewWorkspaceComments,
} from '../api.js';
import type { WorkspaceReviewBatch } from '../model/contracts.js';

export interface WorkspaceReviewData {
  batches: WorkspaceReviewBatch[];
  commentsByBatch: Record<string, WorkspaceReviewComment[]>;
  currentTreeOid: string | null;
  refresh: () => void;
}

/** Loads only saved-worktree review projections and discards stale requests. */
export function useWorkspaceReviewData({
  enabled,
  threadId,
}: {
  enabled: boolean;
  threadId: string | null;
}): WorkspaceReviewData {
  const [batches, setBatches] = useState<WorkspaceReviewBatch[]>([]);
  const [commentsByBatch, setCommentsByBatch] = useState<Record<string, WorkspaceReviewComment[]>>({});
  const [currentTreeOid, setCurrentTreeOid] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const refresh = useCallback(() => setRefreshToken((token) => token + 1), []);
  useEffect(() => {
    if (!enabled || !threadId) {
      setBatches([]);
      setCommentsByBatch({});
      setCurrentTreeOid(null);
      return;
    }
    let cancelled = false;
    void reviewListWorkspaceBatches(threadId).catch(() => [] as WorkspaceReviewBatch[])
      .then(async (loaded) => {
        if (cancelled) return;
        setBatches(loaded);
        const tree = loaded.length > 0 ? await reviewCurrentTree(threadId).catch(() => null) : null;
        if (cancelled) return;
        setCurrentTreeOid(tree);
        const wanted = [loaded[0]?.id, loaded.find((batch) =>
          batch.state === 'completed' && !!tree && batch.treeOid === tree)?.id].filter((id): id is string => !!id);
        const fetched = await Promise.all([...new Set(wanted)].map(async (id) =>
          [id, await reviewWorkspaceComments(id).catch(() => [])] as const));
        if (cancelled) return;
        setCommentsByBatch(Object.fromEntries(fetched));
      });
    return () => { cancelled = true; };
  }, [enabled, threadId, refreshToken]);
  useEffect(() => {
    if (!enabled || !threadId) return;
    let cancelled = false;
    const unlisten = on('review:changed', (change) => {
      if (cancelled || change.scope !== 'workspace' || change.scopeId !== threadId) return;
      refresh();
    });
    return () => {
      cancelled = true;
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, [enabled, refresh, threadId]);
  return { batches, commentsByBatch, currentTreeOid, refresh };
}
