import { useCallback, useEffect, useMemo, useRef } from 'react';

import { EMPTY_TURN_ACTIVITY } from '../../../conversations/transcript/agent-turn/public.js';
import { studioRunUndo } from '../../../../platform/tauri/studio/runs.js';
import type { CanvasAgent, CanvasAgentRun, CanvasAgentStart } from '../model/contracts.js';
import { CANVAS_COPY } from '../model/failure-copy.js';
import { canStopCanvasRun, EMPTY_CANVAS_AGENT_STATE, SETTLE_TIMEOUT_MS } from '../model/run-state.js';
import { isChanged } from '../model/run-summary.js';
import { freezeStart } from '../model/start-request.js';
import type { CanvasAgentIO } from './canvas-agent-io.js';
import { createRunSettle } from './canvas-run-settle.js';
import { createRunOwner } from './run-owner.js';
import { disposeRetirement, registerRetirement } from './retirement-slot.js';
import { useCanvasAgentRun } from './useCanvasAgentRun.js';
import { useCanvasAgentState } from './useCanvasAgentState.js';

export type { CanvasAgentIO } from './canvas-agent-io.js';

/** One headless Canvas agent run owner per Console (canonical 4.4). */
export function useCanvasAgent(io: CanvasAgentIO): CanvasAgent {
  const { state, runtime: rt } = useCanvasAgentState(io);
  const settle = useMemo(() => createRunSettle(rt), [rt]);
  const drive = useCanvasAgentRun(rt, settle);
  const undoing = useRef(false);
  const account = useRef(io.accountKey());

  // Account retirement: fence first, never call native for the old account, never carry results over.
  const retire = useCallback((): void => {
    rt.epochRef.current += 1;
    rt.failedRef.current = null;
    const owner = rt.ownerRef.current;
    if (owner) {
      rt.release(owner);
      owner.handle?.release();
    }
    rt.update(() => EMPTY_CANVAS_AGENT_STATE);
  }, [rt]);
  const start = useCallback((input: CanvasAgentStart): boolean => {
    if (rt.disposedRef.current || rt.ownerRef.current || rt.stateRef.current.run) return false;
    const request = freezeStart(input);
    if (!request) return false;
    const retirement = rt.retirementRef.current;
    if (retirement.slot.state === 'failed') { // the explicit retry of a failed required registration
      registerRetirement(retirement, () => rt.disposedRef.current, retire);
      return false;
    }
    const tab = rt.ioRef.current.readTab(request.tabId);
    if (!tab || tab.projectId !== request.projectId || tab.threadId !== request.threadId) return false;
    const owner = createRunOwner(request, tab.title, rt.ioRef.current.accountKey(), rt.epochRef.current);
    rt.ownerRef.current = owner;
    rt.failedRef.current = null; // a later start clears the retained failed request (canonical 4.5)
    rt.update((current) => ({
      ...current,
      run: {
        runId: null, projectId: request.projectId, tabId: request.tabId, threadId: request.threadId,
        title: tab.title, phase: 'starting', activities: EMPTY_TURN_ACTIVITY, decisions: [],
        generation: null, startedAt: Date.now(), recovery: null,
      },
      notice: null,
    }));
    void drive(owner);
    return true;
  }, [drive, retire, rt]);

  const stop = useCallback((): void => {
    const owner = rt.ownerRef.current;
    const run = rt.stateRef.current.run;
    if (!owner || !run || !canStopCanvasRun(run.phase)) return;
    void settle.terminate(owner);
  }, [rt, settle]);

  const respond = useCallback(async (requestId: string, response: Record<string, unknown>): Promise<void> => {
    const owner = rt.ownerRef.current;
    const run = rt.stateRef.current.run;
    if (!owner?.handle || !rt.authority(owner) || run?.phase !== 'waiting'
      || !run.decisions.some((item) => item.nativeRequestId === requestId)) {
      throw new Error('This request is no longer available.');
    }
    await owner.handle.respond(requestId, response);
    if (!rt.authority(owner) || owner.settleStarted) return;
    rt.update((current) => current.run ? { ...current, run: { ...current.run,
      decisions: current.run.decisions.filter((item) => item.nativeRequestId !== requestId) } } : current);
    rt.publish(owner);
  }, [rt]);

  const undoRun = useCallback(async (projectId: string, runId: string): Promise<void> => {
    if (undoing.current || rt.disposedRef.current || rt.stateRef.current.run) return;
    const entry = Object.values(rt.stateRef.current.results)
      .find((item) => item.projectId === projectId && item.runId === runId && !item.undone
        && isChanged(item.summary)); // an unconfirmed run.end never enables Undo run
    if (!entry) return;
    const who = rt.ioRef.current.accountKey();
    const epoch = rt.epochRef.current;
    const current = (): boolean => !rt.disposedRef.current && rt.epochRef.current === epoch
      && rt.ioRef.current.accountKey() === who;
    undoing.current = true;
    try {
      const reply: unknown = await studioRunUndo({ project_id: projectId, run_id: runId });
      if (!current()) return;
      const undone = (reply as { undone?: unknown } | null)?.undone;
      if (typeof undone !== 'number' || !Number.isSafeInteger(undone) || undone < 0) throw new Error('malformed');
      rt.update((previous) => {
        const result = previous.results[entry.tabId];
        if (!result || result.runId !== runId) return previous;
        return {
          ...previous,
          results: { ...previous.results, [entry.tabId]: { ...result, undone: true } },
          notice: previous.notice?.tabId === entry.tabId ? null : previous.notice,
        };
      });
    } catch {
      if (current()) {
        rt.update((previous) => ({ ...previous, notice: {
          tabId: entry.tabId, projectId: entry.projectId, threadId: entry.request.threadId, message: CANVAS_COPY.undo,
        } }));
      }
    } finally {
      undoing.current = false;
    }
  }, [rt]);

  const reclaim = useCallback((tabId: string): CanvasAgentStart | null => {
    if (rt.stateRef.current.run) return null;
    const result = rt.stateRef.current.results[tabId];
    if (!result) {
      // Initial start failure: the exact original request, only for the exact current tab identities.
      const failed = rt.failedRef.current;
      const tab = rt.ioRef.current.readTab(tabId);
      if (!failed || failed.tabId !== tabId || !tab
        || tab.projectId !== failed.projectId || tab.threadId !== failed.threadId) return null;
      rt.failedRef.current = null;
      rt.update((current) => current.notice?.tabId === tabId ? { ...current, notice: null } : current);
      return failed;
    }
    rt.update((current) => ({
      ...current,
      results: Object.fromEntries(Object.entries(current.results).filter(([id]) => id !== tabId)),
      notice: current.notice?.tabId === tabId ? null : current.notice,
    }));
    return result.request;
  }, [rt]);

  const dismissNotice = useCallback((): void => {
    rt.update((current) => current.notice ? { ...current, notice: null } : current);
  }, [rt]);

  const settleMatching = useCallback(async (match: (run: CanvasAgentRun) => boolean): Promise<boolean> => {
    const affected = (): boolean => { const run = rt.stateRef.current.run; return run !== null && match(run); };
    if (!affected()) return true;
    if (rt.stateRef.current.run?.recovery) return false;
    stop();
    const deadline = Date.now() + SETTLE_TIMEOUT_MS;
    while (affected() && Date.now() < deadline) {
      if (rt.stateRef.current.run?.recovery) return false;
      await rt.nextRelease(Math.min(100, deadline - Date.now()));
    }
    return !affected();
  }, [rt, stop]);
  const settleForThreads = useCallback((threadIds: ReadonlySet<string>) =>
    settleMatching((run) => threadIds.has(run.threadId)), [settleMatching]);
  const settleForTab = useCallback((tabId: string) =>
    settleMatching((run) => run.tabId === tabId), [settleMatching]);

  useEffect(() => {
    const key = rt.ioRef.current.accountKey();
    if (key !== account.current) { account.current = key; retire(); }
  });
  useEffect(() => {
    // The workspace owner's retirement slot belongs to Canvas tab commands; this is a typed listener of its own.
    registerRetirement(rt.retirementRef.current, () => rt.disposedRef.current, retire);
    return () => disposeRetirement(rt.retirementRef.current);
  }, [retire, rt]);
  // Unmount: close first; run.end follows only a confirmed close. No publication after this.
  useEffect(() => {
    rt.disposedRef.current = false;
    return () => {
      rt.disposedRef.current = true;
      const owner = rt.ownerRef.current;
      if (!owner) return;
      owner.cancelled = true;
      if (owner.handle) void settle.terminate(owner).catch(() => owner.handle?.release());
    };
  }, [rt, settle]);

  return { state, start, stop, respond, undoRun, reclaim, dismissNotice, settleForThreads, settleForTab };
}
