import { useCallback, useMemo, useRef, useState, type MutableRefObject } from 'react';

import type { AgentTurnHandle } from '../../../../conversations/transcript/agent-turn/public.js';
import { EMPTY_DOCUMENT_AGENT_STATE } from '../model/contracts.js';
import type {
  DocumentAgentIO,
  DocumentAgentPhase,
  DocumentAgentRecovery,
  DocumentAgentState,
  DocumentAgentStart,
} from '../model/contracts.js';

/** Ownership of a session requested before its handle has been returned. */
export interface PendingDocumentAgentStart {
  cancelled: 'stopped' | null;
}

/** The document a turn is bound to, captured before the first await. */
export interface DocumentAgentTarget {
  tabId: string;
  threadId: string;
  path: string;
  /** The bytes to put back if the turn does not complete normally. */
  baseline: string;
  agentLabel: string;
  documentTitle: string;
  request: DocumentAgentStart;
}

export interface DocumentAgentRuntime {
  stateRef: MutableRefObject<DocumentAgentState>;
  ioRef: MutableRefObject<DocumentAgentIO>;
  handleRef: MutableRefObject<AgentTurnHandle | null>;
  pendingStartRef: MutableRefObject<PendingDocumentAgentStart | null>;
  stoppedRef: MutableRefObject<boolean>;
  targetRef: MutableRefObject<DocumentAgentTarget | null>;
  update: (next: (current: DocumentAgentState) => DocumentAgentState) => void;
  enter: (phase: DocumentAgentPhase, recovery: DocumentAgentRecovery | null) => void;
}

/** Owns the one rendered state and the mutable references used across awaits. */
export function useDocumentAgentState(io: DocumentAgentIO) {
  const [state, setState] = useState<DocumentAgentState>(EMPTY_DOCUMENT_AGENT_STATE);
  // The async flow reads state across awaits, where render-time values are stale.
  const stateRef = useRef(state);
  const ioRef = useRef(io);
  ioRef.current = io;
  const handleRef = useRef<AgentTurnHandle | null>(null);
  const pendingStartRef = useRef<PendingDocumentAgentStart | null>(null);
  const stoppedRef = useRef(false);
  const targetRef = useRef<DocumentAgentTarget | null>(null);
  const update = useCallback((next: (current: DocumentAgentState) => DocumentAgentState): void => {
    stateRef.current = next(stateRef.current);
    setState(stateRef.current);
  }, []);
  const enter = useCallback((phase: DocumentAgentPhase, recovery: DocumentAgentRecovery | null): void => {
    update((current) => current.run
      ? { ...current, run: { ...current.run, phase, recovery } }
      : current);
  }, [update]);
  const runtime = useMemo<DocumentAgentRuntime>(() => ({
    stateRef,
    ioRef,
    handleRef,
    pendingStartRef,
    stoppedRef,
    targetRef,
    update,
    enter,
  }), [enter, update]);

  return { state, runtime };
}
