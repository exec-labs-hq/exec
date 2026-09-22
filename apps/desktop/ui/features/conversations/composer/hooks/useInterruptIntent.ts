import { useCallback, useEffect, useState } from 'react';

interface InterruptIntentOptions {
  readonly activeConversationId: string | null;
  readonly isWorking: boolean;
  readonly onInterrupt: (conversationId: string) => Promise<void>;
}

const INTERRUPT_FAILURE = 'Could not stop the task. Try again.';

/**
 * Holds the local acknowledgement that a person asked to stop one conversation.
 *
 * This is intentionally not a durable task status. The durable conversation
 * snapshot remains the only source allowed to say that work has stopped.
 */
export function useInterruptIntent({
  activeConversationId,
  isWorking,
  onInterrupt,
}: InterruptIntentOptions) {
  const [stoppingConversationId, setStoppingConversationId] = useState<string | null>(null);
  const [failureConversationId, setFailureConversationId] = useState<string | null>(null);

  const isStopping = isWorking
    && stoppingConversationId !== null
    && stoppingConversationId === activeConversationId;

  const failure = failureConversationId !== null
    && failureConversationId === activeConversationId
    ? INTERRUPT_FAILURE
    : null;

  useEffect(() => {
    if (stoppingConversationId !== null && (!isWorking || stoppingConversationId !== activeConversationId)) {
      setStoppingConversationId(null);
    }
  }, [activeConversationId, isWorking, stoppingConversationId]);

  useEffect(() => {
    if (failureConversationId !== null && failureConversationId !== activeConversationId) {
      setFailureConversationId(null);
    }
  }, [activeConversationId, failureConversationId]);

  const clearFailure = useCallback((): void => {
    setFailureConversationId(null);
  }, []);

  const requestInterrupt = useCallback(async (conversationId: string): Promise<void> => {
    if (
      !conversationId
      || stoppingConversationId !== null
      || conversationId !== activeConversationId
      || !isWorking
    ) {
      return;
    }

    setStoppingConversationId(conversationId);
    setFailureConversationId(null);

    try {
      await onInterrupt(conversationId);
    } catch {
      setStoppingConversationId(null);
      setFailureConversationId(conversationId);
    }
  }, [activeConversationId, isWorking, onInterrupt, stoppingConversationId]);

  return { clearFailure, failure, isStopping, requestInterrupt };
}
