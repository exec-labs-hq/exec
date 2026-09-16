import { useCallback, useEffect, type MutableRefObject } from 'react';

import { afterNextPaint } from '../../../components/hooks/index.js';

interface UseManagedConversationWarmupOptions<TReady> {
  cancelPendingManagedWarm: MutableRefObject<(() => void) | null>;
  harnessReadyByConversation: MutableRefObject<Record<string, TReady>>;
  pendingManagedWarmConversationId: MutableRefObject<string | null>;
  resumeManagedConversation: (conversationId: string) => Promise<TReady>;
  resumedConversationIds: MutableRefObject<Set<string>>;
}

/** Warms only the newest saved conversation after its history has painted. */
export function useManagedConversationWarmup<TReady>({
  cancelPendingManagedWarm,
  harnessReadyByConversation,
  pendingManagedWarmConversationId,
  resumeManagedConversation,
  resumedConversationIds,
}: UseManagedConversationWarmupOptions<TReady>): {
  warmManagedConversationWhenIdle: (conversationId: string) => void;
} {
  const warmManagedConversationWhenIdle = useCallback((conversationId: string): void => {
    pendingManagedWarmConversationId.current = conversationId;
    if (cancelPendingManagedWarm.current) return;

    const warm = (): void => {
      cancelPendingManagedWarm.current = null;
      const candidate = pendingManagedWarmConversationId.current;
      pendingManagedWarmConversationId.current = null;
      if (!candidate
        || resumedConversationIds.current.has(candidate)
        || harnessReadyByConversation.current[candidate]) return;

      resumedConversationIds.current.add(candidate);
      void resumeManagedConversation(candidate).catch(() => undefined);
    };

    const cancelPaint = afterNextPaint(() => {
      const idleWindow = window as typeof window & {
        requestIdleCallback?: (work: () => void, options: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (idleWindow.requestIdleCallback) {
        const idleId = idleWindow.requestIdleCallback(warm, { timeout: 1_000 });
        cancelPendingManagedWarm.current = () => idleWindow.cancelIdleCallback?.(idleId);
        return;
      }
      const timeoutId = window.setTimeout(warm, 250);
      cancelPendingManagedWarm.current = () => window.clearTimeout(timeoutId);
    });
    cancelPendingManagedWarm.current = cancelPaint;
  }, [
    cancelPendingManagedWarm,
    harnessReadyByConversation,
    pendingManagedWarmConversationId,
    resumeManagedConversation,
    resumedConversationIds,
  ]);

  useEffect(() => () => {
    cancelPendingManagedWarm.current?.();
    cancelPendingManagedWarm.current = null;
    pendingManagedWarmConversationId.current = null;
  }, [cancelPendingManagedWarm, pendingManagedWarmConversationId]);

  return { warmManagedConversationWhenIdle };
}
