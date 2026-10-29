import { useCallback, useMemo } from 'react';

import { orchestrationSendMessage } from '../api/messages.js';
import type { RunView } from '../model/contracts.js';
import { isOpenQuestion, type OrchestrationMessage } from '../model/message.js';
import { useOrchestrationMessages } from './useOrchestrationMessages.js';

/** Typed into a terminal agent's prompt: the keys that mean yes and no. */
const APPROVE_KEYS = 'y';
const DENY_KEYS = 'n';

export interface OpenQuestions {
  /** Questions still waiting for a person, by the agent that asked. */
  byWorkerId: ReadonlyMap<string, readonly OrchestrationMessage[]>;
  /** Sends the person's answer. Resolves once the daemon accepted it, rejects if it did not. */
  answer: (question: OrchestrationMessage, text: string) => Promise<void>;
}

/** What each agent of a run is waiting to ask a person, and the way to answer it. */
export function useOpenQuestions(run: RunView): OpenQuestions {
  const { messages, refresh } = useOrchestrationMessages(run.runId, run.threadId, { workerId: null, questionsOnly: true });

  const byWorkerId = useMemo(() => {
    const grouped = new Map<string, OrchestrationMessage[]>();
    for (const question of messages.filter(isOpenQuestion)) {
      if (question.fromWorkerId) grouped.set(question.fromWorkerId, [...(grouped.get(question.fromWorkerId) ?? []), question]);
    }
    return grouped;
  }, [messages]);

  const answer = useCallback(
    async (question: OrchestrationMessage, text: string): Promise<void> => {
      await orchestrationSendMessage({
        runId: run.runId,
        to: question.fromPath,
        kind: 'answer',
        // A terminal agent's permission prompt takes a keypress, not a sentence.
        text: question.promptKind === 'permission' ? (text === 'Approve' ? APPROVE_KEYS : DENY_KEYS) : text,
        reMessageId: question.messageId,
        idempotencyKey: `answer-${question.messageId}`,
      });
      refresh();
    },
    [run.runId, refresh],
  );

  return { byWorkerId, answer };
}
