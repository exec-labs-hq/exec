import { useCallback, useRef, useSyncExternalStore } from 'react';

import type { TerminalSessionSnapshot } from './session-owner/contracts.js';
import { hasTauriTerminalRuntime, terminalOwner } from './terminalRuntime.js';

/** Reads one terminal's lifecycle snapshot with stable identity between transitions. */
export function useTerminalSessionState(
  threadId: string,
  slotId: string,
): TerminalSessionSnapshot | null {
  const cached = useRef<TerminalSessionSnapshot | null>(null);
  const subscribe = useCallback(
    (onChange: () => void) => (hasTauriTerminalRuntime() ? terminalOwner.subscribe(onChange) : () => {}),
    [],
  );
  const read = useCallback((): TerminalSessionSnapshot | null => {
    const next = hasTauriTerminalRuntime() ? terminalOwner.snapshot(threadId, slotId) : null;
    const previous = cached.current;
    if (previous === null && next === null) return null;
    if (
      previous !== null && next !== null
      && previous.threadId === next.threadId && previous.slotId === next.slotId
      && previous.state === next.state && previous.generation === next.generation
      && previous.lastFailure === next.lastFailure
      && previous.outputBytes === next.outputBytes
    ) return previous;
    cached.current = next;
    return next;
  }, [threadId, slotId]);
  return useSyncExternalStore(subscribe, read, read);
}

export function restartTerminalSession(threadId: string, slotId: string): void {
  void terminalOwner.restart(threadId, slotId);
}
