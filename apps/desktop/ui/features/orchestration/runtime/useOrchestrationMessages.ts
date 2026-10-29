import { useCallback, useEffect, useRef, useState } from 'react';

import { on } from '../../../platform/tauri/events.js';
import { orchestrationMessagesList } from '../api/messages.js';
import type { OrchestrationMessage } from '../model/message.js';

/** The most messages kept in the view. Older ones scroll out of memory, not the ledger. */
const MESSAGES_KEPT = 500;

export interface MessagesFilter {
  /** Only messages sent to or from this agent. Null is every agent. */
  workerId: string | null;
  questionsOnly: boolean;
}

export interface OrchestrationMessagesState {
  messages: OrchestrationMessage[];
  loading: boolean;
  failed: boolean;
}

/**
 * A Run's messages, read incrementally by sequence.
 *
 * The first read starts at the beginning; every later read asks only for what
 * came after the last row seen. A filter change starts over. An answer closes
 * the question it answers, so a question shows as answered without a re-read.
 * A reply that finishes after the view moved on is dropped.
 */
export function useOrchestrationMessages(
  runId: string | null,
  threadId: string | null,
  filter: MessagesFilter,
): OrchestrationMessagesState & { refresh: () => void } {
  const [state, setState] = useState<OrchestrationMessagesState>({ messages: [], loading: false, failed: false });
  const lastSeq = useRef(0);
  const token = useRef(0);
  const { workerId, questionsOnly } = filter;

  const read = useCallback(
    async (reset: boolean) => {
      if (!runId) return;
      const mine = reset ? ++token.current : token.current;
      if (reset) lastSeq.current = 0;
      try {
        // Drain every page so a long backlog is not left half shown.
        let hasMore = true;
        while (hasMore) {
          const page = await orchestrationMessagesList({
            runId,
            workerId,
            // Answers must reach merge even when only questions are displayed.
            questionsOnly: false,
            afterSeq: lastSeq.current,
          });
          if (mine !== token.current) return;
          lastSeq.current = page.messages.at(-1)?.runSeq ?? lastSeq.current;
          hasMore = page.hasMore && page.messages.length > 0;
          setState((current) => ({
            messages: merge(current.messages, page.messages, questionsOnly),
            loading: false,
            failed: false,
          }));
        }
      } catch {
        if (mine === token.current) setState((current) => ({ ...current, loading: false, failed: true }));
      }
    },
    [runId, workerId, questionsOnly],
  );

  useEffect(() => {
    setState({ messages: [], loading: runId !== null, failed: false });
    void read(true);
    const forRun = (payload: { threadId: string }): void => {
      if (threadId === null || payload.threadId === threadId) void read(false);
    };
    const unlisten = [
      on('exec://orchestration-message', forRun),
      on('exec://orchestration-changed', forRun),
    ];
    return () => {
      token.current += 1;
      for (const pending of unlisten) void pending.then((off) => off(), () => undefined);
    };
  }, [read, runId, threadId]);

  const refresh = useCallback(() => void read(false), [read]);
  return { ...state, refresh };
}

/** Add new rows by sequence and close the questions they answer; the oldest fall away past the bound. */
export function merge(
  held: readonly OrchestrationMessage[],
  incoming: readonly OrchestrationMessage[],
  questionsOnly = false,
): OrchestrationMessage[] {
  const byId = new Map(held.map((message) => [message.messageId, message]));
  for (const message of incoming) {
    byId.set(message.messageId, message);
    const asked = message.kind === 'answer' && message.reMessageId ? byId.get(message.reMessageId) : undefined;
    if (asked && asked.resolvedAtMs === null) {
      byId.set(asked.messageId, { ...asked, resolvedAtMs: message.createdAtMs });
    }
  }
  return [...byId.values()]
    .filter((message) => !questionsOnly || message.kind === 'question')
    .sort((a, b) => a.runSeq - b.runSeq)
    .slice(-MESSAGES_KEPT);
}
