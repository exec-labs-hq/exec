import { useCallback, useMemo, useState } from 'react';
import { getChatProcessing, processTrajectory, skipTrajectory } from '../api/client.js';
import { isActiveProcessing, isFastProcessing, type ChatProcessing } from '../model/chat-processing.js';
import { useActionRunner } from './useActionRunner.js';
import { useLatestCallback } from './useLatestCallback.js';
import { usePoll } from './usePoll.js';

const FAST_POLL_MS = 2_000;
const SLOW_POLL_MS = 10_000;
/** The most chats the daemon answers for at once. */
const MAX_POLLED = 100;
const START_FAILED = "Couldn't start processing. Please try again.";
const SKIP_FAILED = "Couldn't skip this chat. Please try again.";

interface Fresher {
  /** The loaded value this answer replaces. A newer load makes the answer obsolete. */
  basis: ChatProcessing | undefined;
  value: ChatProcessing;
}

export interface UseChatProcessingOptions {
  /** What the daemon last said about each chat, as loaded with the chats themselves. */
  loaded: ReadonlyMap<string, ChatProcessing>;
  /** Called when a chat that was moving has settled, so its record can be reloaded. */
  onSettled?: (trajectoryId: string) => void;
}

/**
 * Live processing state for the chats on screen. The daemon owns the truth, so
 * a reload or a return to the screen shows it again with nothing to restore.
 * An action shows its answer straight away, and polling follows only the chats
 * that are still moving.
 */
export function useChatProcessing({ loaded, onSettled }: UseChatProcessingOptions) {
  const [fresher, setFresher] = useState<ReadonlyMap<string, Fresher>>(new Map());
  const actions = useActionRunner();

  const current = useCallback((id: string): ChatProcessing | undefined => {
    const answer = fresher.get(id);
    return answer && answer.basis === loaded.get(id) ? answer.value : loaded.get(id);
  }, [fresher, loaded]);
  const currentNow = useLatestCallback(current);

  const record = useCallback((chats: readonly ChatProcessing[]) => {
    setFresher((previous) => {
      const next = new Map(previous);
      for (const chat of chats) next.set(chat.trajectory_id, { basis: loaded.get(chat.trajectory_id), value: chat });
      return next;
    });
  }, [loaded]);

  const movingKey = [...loaded.keys()].filter((id) => isActiveProcessing(current(id))).sort().join('\n');
  const moving = useMemo(() => (movingKey ? movingKey.split('\n').slice(0, MAX_POLLED) : []), [movingKey]);
  const fast = moving.some((id) => isFastProcessing(current(id)));

  usePoll(async (signal) => {
    const answers = await getChatProcessing(moving);
    if (signal.aborted) return;
    const settled = answers.filter((chat) => isActiveProcessing(currentNow(chat.trajectory_id)) && !isActiveProcessing(chat));
    record(answers);
    settled.forEach((chat) => onSettled?.(chat.trajectory_id));
  }, moving.length === 0 ? null : fast ? FAST_POLL_MS : SLOW_POLL_MS);

  const act = useCallback(async (id: string, operation: (id: string) => Promise<ChatProcessing>, failure: string) => {
    await actions.run(id, async () => record([await operation(id)]), failure);
  }, [actions.run, record]);

  return {
    current,
    process: useCallback((id: string) => act(id, processTrajectory, START_FAILED), [act]),
    skip: useCallback((id: string) => act(id, skipTrajectory, SKIP_FAILED), [act]),
    pendingId: actions.pendingId,
    error: actions.error,
    clearError: actions.clearError,
  };
}
