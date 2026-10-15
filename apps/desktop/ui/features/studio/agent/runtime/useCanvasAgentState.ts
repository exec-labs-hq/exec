import { useCallback, useMemo, useRef, useState, type MutableRefObject } from 'react';

import type { CanvasAgentIO } from './canvas-agent-io.js';
import type { RunOwner } from './run-owner.js';
import { EMPTY_CANVAS_AGENT_STATE, type CanvasAgentState } from '../model/run-state.js';
import type { CanvasSignalSnapshot } from '../model/run-signals.js';
import type { CanvasAgentStart } from '../model/contracts.js';
import { createRetirementSlot, type RetirementSlot } from './retirement-slot.js';

export interface CanvasAgentRuntime {
  stateRef: MutableRefObject<CanvasAgentState>;
  ioRef: MutableRefObject<CanvasAgentIO>;
  ownerRef: MutableRefObject<RunOwner | null>;
  /** Advanced by native retirement and account change; an owner captures it at claim. */
  epochRef: MutableRefObject<number>;
  disposedRef: MutableRefObject<boolean>;
  /** The required retirement registration; a run waits for it before any native effect. */
  retirementRef: MutableRefObject<RetirementSlot>;
  /**
   * Canonical 4.5: the immutable original request of ONE initial start failure that produced a notice
   * but no run id or result. A single slot, never a map; cleared by a later start, retirement and reclaim.
   */
  failedRef: MutableRefObject<CanvasAgentStart | null>;
  update: (next: (current: CanvasAgentState) => CanvasAgentState) => void;
  /** Account, retirement epoch and exact owner are current and the hook is mounted: effects and publication allowed. */
  authority: (owner: RunOwner) => boolean;
  /** Account and retirement epoch only: native cleanup of this owner's own session is still permitted after unmount. */
  nativeAllowed: (owner: RunOwner) => boolean;
  /** The exact tab still exists with the same project and thread. */
  tabAlive: (owner: RunOwner) => boolean;
  /** Recompute phase and generation from signals and flags; updates state only on change. */
  publish: (owner: RunOwner) => void;
  /** Mark released: retire listeners and signals, drop the ref, wake settle waiters. */
  release: (owner: RunOwner) => void;
  /** Resolves at the next release or after ms, whichever comes first. */
  nextRelease: (ms: number) => Promise<void>;
}

export function useCanvasAgentState(io: CanvasAgentIO) {
  const [state, setState] = useState<CanvasAgentState>(EMPTY_CANVAS_AGENT_STATE);
  const stateRef = useRef(state);
  const ioRef = useRef(io);
  ioRef.current = io;
  const ownerRef = useRef<RunOwner | null>(null);
  const epochRef = useRef(0);
  const disposedRef = useRef(false);
  const retirementRef = useRef<RetirementSlot>(createRetirementSlot());
  const failedRef = useRef<CanvasAgentStart | null>(null);
  const waiters = useRef(new Set<() => void>());

  const update = useCallback((next: (current: CanvasAgentState) => CanvasAgentState): void => {
    stateRef.current = next(stateRef.current);
    setState(stateRef.current);
  }, []);
  const nativeAllowed = useCallback((owner: RunOwner): boolean =>
    epochRef.current === owner.epoch && ioRef.current.accountKey() === owner.account, []);
  const authority = useCallback((owner: RunOwner): boolean =>
    !disposedRef.current && !owner.released && ownerRef.current === owner && nativeAllowed(owner), [nativeAllowed]);
  const tabAlive = useCallback((owner: RunOwner): boolean => {
    const tab = ioRef.current.readTab(owner.request.tabId);
    return tab !== null && tab.projectId === owner.request.projectId && tab.threadId === owner.request.threadId;
  }, []);
  const publish = useCallback((owner: RunOwner): void => {
    if (!authority(owner)) return;
    update((current) => {
      const run = current.run;
      if (!run) return current;
      const flags = { blocked: run.recovery !== null, settling: owner.settleStarted, waiting: run.decisions.length > 0 };
      const snapshot: CanvasSignalSnapshot = owner.signals
        ? owner.signals.snapshot(flags)
        : { phase: flags.blocked ? 'blocked' : flags.settling ? 'settling' : flags.waiting ? 'waiting' : 'starting',
          generation: null };
      const runId = owner.scope?.runId ?? null;
      const before = run.generation;
      const after = snapshot.generation;
      const sameGeneration = before === after || (before !== null && after !== null
        && before.done === after.done && before.total === after.total && before.model === after.model);
      if (snapshot.phase === run.phase && sameGeneration && runId === run.runId) return current;
      return { ...current, run: { ...run, phase: snapshot.phase, generation: after, runId } };
    });
  }, [authority, update]);
  const release = useCallback((owner: RunOwner): void => {
    owner.released = true;
    owner.listeners?.retire();
    owner.signals?.clear();
    if (ownerRef.current === owner) ownerRef.current = null;
    for (const wake of [...waiters.current]) wake();
  }, []);
  const nextRelease = useCallback((ms: number): Promise<void> => new Promise<void>((resolve) => {
    const done = (): void => { window.clearTimeout(timer); waiters.current.delete(done); resolve(); };
    const timer = window.setTimeout(done, ms);
    waiters.current.add(done);
  }), []);

  const runtime = useMemo<CanvasAgentRuntime>(() => ({
    stateRef, ioRef, ownerRef, epochRef, disposedRef, retirementRef, failedRef, update, authority, nativeAllowed, tabAlive,
    publish, release, nextRelease,
  }), [authority, nativeAllowed, nextRelease, publish, release, tabAlive, update]);
  return { state, runtime };
}
