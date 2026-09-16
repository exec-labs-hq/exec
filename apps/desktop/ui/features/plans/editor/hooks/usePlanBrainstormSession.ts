import { useCallback, useEffect, useRef, useState } from 'react';

import type { AgentTurnHandle } from '../../../conversations/transcript/agent-turn/public.js';
import type {
  BrainstormPhase,
  BrainstormRecovery,
  PendingBrainstormStart,
} from '../model/brainstorm.js';

/** Owns cancellation, recovery, and unmount cleanup for one read-only plan turn. */
export function usePlanBrainstormSession(agentName: string) {
  const [phase, setPhase] = useState<BrainstormPhase>('idle');
  const [notice, setNotice] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<BrainstormRecovery | null>(null);
  const handleRef = useRef<AgentTurnHandle | null>(null);
  const pendingStartRef = useRef<PendingBrainstormStart | null>(null);
  const stoppedRef = useRef(false);
  const phaseRef = useRef<BrainstormPhase>('idle');
  phaseRef.current = phase;

  const enter = useCallback((next: BrainstormPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);
  const currentPhase = useCallback((): BrainstormPhase => phaseRef.current, []);
  const releaseIfClosed = useCallback(() => {
    if (handleRef.current && !handleRef.current.isClosed()) return;
    handleRef.current = null;
  }, []);

  const terminate = useCallback(async (handle: AgentTurnHandle): Promise<void> => {
    try {
      await handle.stop();
      releaseIfClosed();
      setRecovery(null);
      setNotice('Stopped. The plan is unchanged.');
      enter('idle');
    } catch {
      setNotice(null);
      setRecovery({
        kind: 'stop-failed',
        message: `${agentName} couldn't be stopped, so this plan is locked until it is.`,
        retryLabel: 'Try stopping again',
        onRetry: () => void terminate(handle),
        onKeepAgentText: null,
      });
      enter('recovering');
    }
  }, [agentName, enter, releaseIfClosed]);

  const stop = useCallback(async () => {
    stoppedRef.current = true;
    const handle = handleRef.current;
    if (!handle) {
      if (pendingStartRef.current) pendingStartRef.current.cancelled = 'stopped';
      return;
    }
    await terminate(handle);
  }, [terminate]);

  useEffect(() => () => {
    if (pendingStartRef.current) pendingStartRef.current.cancelled = 'abandoned';
    const handle = handleRef.current;
    if (!handle) return;
    handleRef.current = null;
    void handle.stop().catch(() => handle.release());
  }, []);

  return {
    currentPhase,
    enter,
    handleRef,
    notice,
    pendingStartRef,
    phase,
    phaseRef,
    recovery,
    releaseIfClosed,
    setNotice,
    setRecovery,
    stop,
    stoppedRef,
    terminate,
  };
}
