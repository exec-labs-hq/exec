import {
  EMPTY_TURN_ACTIVITY,
  settleTurnActivity,
  UNCONTROLLED_COPY,
  type TurnTermination,
} from '../../../conversations/transcript/agent-turn/public.js';
import { studioRunEnd } from '../../../../platform/tauri/studio/runs.js';
import type { CanvasAgentResult } from '../model/contracts.js';
import { CANVAS_COPY, runFailureCopy, startFailureCopy } from '../model/failure-copy.js';
import { retainResults } from '../model/run-state.js';
import { parseRunSummary, resultStatus, type RunSummary } from '../model/run-summary.js';
import type { RunOwner } from './run-owner.js';
import type { CanvasAgentRuntime } from './useCanvasAgentState.js';

export interface RunSettle {
  /** No native session exists: publish an optional notice (never a fabricated run result) and release. */
  abandon: (owner: RunOwner, message: string | null) => void;
  /** startAgentTurn rejected before returning a handle. */
  afterStartFailure: (owner: RunOwner, error: unknown) => Promise<void>;
  /** Single-flight settlement of a finished turn; retains the owner when closure is uncertain. */
  settle: (owner: RunOwner, termination: TurnTermination) => Promise<void>;
  /** Stop request: close the captured session, then settle as stopped. */
  terminate: (owner: RunOwner) => Promise<void>;
}

const ZERO: RunSummary = { created: 0, updated: 0, deleted: 0, images: [] };
const codeOf = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
};

/** The notice always names the exact tab, project and worktree thread of its owner (canonical 4.5). */
const noticeOf = (owner: RunOwner, message: string) => ({
  tabId: owner.request.tabId, projectId: owner.request.projectId, threadId: owner.request.threadId, message,
});

export function createRunSettle(rt: CanvasAgentRuntime): RunSettle {
  function block(owner: RunOwner, message: string): void {
    if (!rt.authority(owner)) return;
    rt.update((current) => current.run ? { ...current, run: { ...current.run, recovery: {
      message, retryLabel: 'Try stopping again', onRetry: () => { void closeAgain(owner); },
    } } } : current);
    rt.publish(owner);
  }

  function abandon(owner: RunOwner, message: string | null): void {
    if (rt.authority(owner)) {
      // No run id or result exists: keep the exact original request in the one failed-input slot.
      rt.failedRef.current = message ? owner.request : null;
      rt.update((current) => ({ ...current, run: null, notice: message ? noticeOf(owner, message) : null }));
    }
    rt.release(owner);
  }

  async function finish(owner: RunOwner): Promise<void> {
    const outcome = owner.outcome ?? 'stopped';
    owner.settleStarted = true;
    rt.publish(owner);
    const runId = owner.scope?.runId ?? null;
    let summary: RunSummary | null = null;
    // run.end is single-shot natively: one attempt, only after the session is proven closed.
    if (runId && rt.nativeAllowed(owner)) {
      try {
        summary = parseRunSummary(await studioRunEnd({
          project_id: owner.request.projectId, run_id: runId, outcome,
        }));
      } catch { summary = null; }
    }
    if (!rt.authority(owner)) { rt.release(owner); return; }
    const { tabId, projectId } = owner.request;
    if (!runId) {
      const failure = owner.failure ?? (outcome === 'failed' ? runFailureCopy(owner.request.agentLabel) : null);
      rt.failedRef.current = failure ? owner.request : null;
      rt.update((current) => ({
        ...current, run: null, notice: failure ? noticeOf(owner, failure) : null,
      }));
      rt.release(owner);
      return;
    }
    const message = summary
      ? (outcome === 'failed' ? runFailureCopy(owner.request.agentLabel) : null)
      : CANVAS_COPY.unconfirmed;
    const activities = rt.stateRef.current.run?.activities ?? EMPTY_TURN_ACTIVITY;
    const result: CanvasAgentResult = {
      runId, projectId, tabId,
      status: summary ? resultStatus(outcome, summary) : 'failed',
      undone: false, summary: summary ?? ZERO,
      activities: settleTurnActivity(activities, outcome === 'stopped'),
      message, completedAt: Date.now(), request: owner.request,
    };
    const keep = rt.tabAlive(owner);
    rt.update((current) => ({
      run: null,
      notice: message ? noticeOf(owner, message) : null,
      results: keep
        ? retainResults(current.results, (id) => rt.ioRef.current.readTab(id) !== null, result)
        : current.results,
    }));
    rt.release(owner);
  }

  function settle(owner: RunOwner, termination: TurnTermination): Promise<void> {
    if (owner.settling) return owner.settling;
    const attempt = (async (): Promise<void> => {
      if (owner.released) return;
      const sessionOpen = !!owner.scope?.sessionId && !owner.scope.closed;
      if (termination.kind === 'uncontrolled' || sessionOpen) {
        block(owner, UNCONTROLLED_COPY); // fixed reviewed copy; vendor text is never shown
        return;
      }
      owner.outcome = owner.outcome
        ?? (owner.cancelled || termination.kind === 'stopped' ? 'stopped'
          : termination.kind === 'failed' ? 'failed' : 'completed');
      await finish(owner);
    })();
    owner.settling = attempt;
    const clear = (): void => { if (owner.settling === attempt) owner.settling = null; };
    void attempt.then(clear, clear);
    return attempt;
  }

  function closeAgain(owner: RunOwner): Promise<void> {
    if (owner.closing) return owner.closing;
    if (owner.released || !rt.authority(owner)) return Promise.resolve();
    const attempt = (async (): Promise<void> => {
      try {
        if (owner.handle) await owner.handle.stop();
        else await owner.closeNow?.();
      } catch { return; } // still blocked, still owned
      if (owner.scope?.sessionId && !owner.scope.closed) return;
      rt.update((current) => current.run ? { ...current, run: { ...current.run, recovery: null } } : current);
      rt.publish(owner);
      await settle(owner, { kind: 'stopped' });
    })();
    owner.closing = attempt;
    const clear = (): void => { if (owner.closing === attempt) owner.closing = null; };
    void attempt.then(clear, clear);
    return attempt;
  }

  async function afterStartFailure(owner: RunOwner, error: unknown): Promise<void> {
    owner.outcome = owner.cancelled ? 'stopped' : 'failed';
    owner.failure = startFailureCopy(codeOf(error));
    const scope = owner.scope;
    if (scope?.sessionId && !scope.closed) {
      // Account retired: native owns this session's cleanup; make no cross-account call.
      if (!rt.nativeAllowed(owner)) { rt.release(owner); return; }
      try { await owner.closeNow?.(); } catch {
        if (rt.authority(owner)) block(owner, UNCONTROLLED_COPY);
        return;
      }
    }
    await finish(owner);
  }

  async function terminate(owner: RunOwner): Promise<void> {
    owner.cancelled = true;
    owner.settleStarted = true;
    rt.publish(owner);
    const handle = owner.handle;
    if (!handle) return; // the start flow observes `cancelled` and terminates once the handle exists
    try { await handle.stop(); } catch { block(owner, UNCONTROLLED_COPY); return; }
    await settle(owner, { kind: 'stopped' });
  }

  return { abandon, afterStartFailure, settle, terminate };
}
