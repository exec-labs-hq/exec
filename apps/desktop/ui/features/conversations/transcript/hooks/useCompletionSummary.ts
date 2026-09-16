import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';

import type { HarnessLedgerTurn } from '../../../../entities/harness/model/ledger.js';
import { getGitStatus } from '../../../../platform/tauri/git/workspace.js';
import {
  latestCompletedTurnId,
  summarizeWorkspaceChanges,
  type WorktreeCompletionSummary,
} from '../model/completion-summary.js';

interface CompletionSummaryOptions {
  conversationId: string;
  worktreePath: string | null | undefined;
  turns: readonly HarnessLedgerTurn[];
  atLatestRef: MutableRefObject<boolean>;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
}

interface CompletionSummaryState {
  completionSummary: WorktreeCompletionSummary | null;
  latestCompletedTurn: string | null;
}

/** Reads current Git facts for the latest completed turn without retaining stale results. */
export function useCompletionSummary({
  conversationId,
  worktreePath,
  turns,
  atLatestRef,
  scrollToBottom,
}: CompletionSummaryOptions): CompletionSummaryState {
  const [completionSummary, setCompletionSummary] = useState<WorktreeCompletionSummary | null>(null);
  const requestKeyRef = useRef<string | null>(null);
  const latestCompletedTurn = useMemo(() => latestCompletedTurnId(turns), [turns]);

  useEffect(() => {
    if (!worktreePath || !latestCompletedTurn) {
      requestKeyRef.current = null;
      setCompletionSummary(null);
      return;
    }
    const target = { conversationId, worktreePath, turnId: latestCompletedTurn };
    const requestKey = [conversationId, worktreePath, latestCompletedTurn].join('\u0000');
    if (requestKeyRef.current === requestKey) return;
    requestKeyRef.current = requestKey;

    void getGitStatus(worktreePath)
      .then((changes) => {
        if (requestKeyRef.current !== requestKey) return;
        const summary = summarizeWorkspaceChanges(changes);
        setCompletionSummary({ ...target, summary });
        if (summary.filesChanged > 0 && atLatestRef.current) scrollToBottom('instant');
      })
      .catch(() => {
        if (requestKeyRef.current !== requestKey) return;
        setCompletionSummary({ ...target, summary: null });
      });
  }, [conversationId, latestCompletedTurn, worktreePath]);

  return { completionSummary, latestCompletedTurn };
}
