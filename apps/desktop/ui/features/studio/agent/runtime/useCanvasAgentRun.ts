import { useCallback } from 'react';

import {
  appendTurnActivity,
  startAgentTurn,
  type AgentTurnHandle,
} from '../../../conversations/transcript/agent-turn/public.js';
import { CANVAS_COPY } from '../model/failure-copy.js';
import { canvasTurnPrompt } from '../model/prompt.js';
import { createCanvasRunSignals } from '../model/run-signals.js';
import { registerCanvasRunListeners } from './canvas-run-listeners.js';
import type { RunSettle } from './canvas-run-settle.js';
import { canvasTurnScope } from './canvas-turn-scope.js';
import type { RunOwner } from './run-owner.js';
import type { CanvasAgentRuntime } from './useCanvasAgentState.js';

/**
 * Drives one claimed run from the pre-create settle to the settled turn. Every await is followed by
 * an authority check; an owner that lost authority makes no further native call except closing its
 * own session when only this hook (not the account) went away.
 */
export function useCanvasAgentRun(rt: CanvasAgentRuntime, settle: RunSettle) {
  return useCallback(async (owner: RunOwner): Promise<void> => {
    const { request } = owner;
    try {
      // The required retirement listener is bound before any settle, listener or native effect.
      await rt.retirementRef.current.slot.promise;
    } catch {
      settle.abandon(owner, CANVAS_COPY.progress);
      return;
    }
    try {
      // The agent must read what the person sees: completed local edits reach the host first.
      await rt.ioRef.current.settleTab(request.tabId);
    } catch {
      settle.abandon(owner, CANVAS_COPY.sync);
      return;
    }
    if (!rt.authority(owner) || owner.cancelled) {
      settle.abandon(owner, owner.cancelled ? CANVAS_COPY.stoppedEarly : null);
      return;
    }
    const listeners = registerCanvasRunListeners({
      projectId: request.projectId,
      isLive: () => rt.authority(owner),
      onChange: () => rt.publish(owner),
    });
    owner.listeners = listeners;
    try {
      await listeners.ready;
    } catch {
      settle.abandon(owner, CANVAS_COPY.progress);
      return;
    }
    if (!rt.authority(owner) || owner.cancelled) {
      settle.abandon(owner, owner.cancelled ? CANVAS_COPY.stoppedEarly : null);
      return;
    }
    const made = canvasTurnScope({
      threadId: request.threadId,
      projectId: request.projectId,
      effort: request.effort ?? null,
      authority: () => rt.authority(owner),
      allowClose: () => rt.nativeAllowed(owner),
      mayPrompt: () => rt.authority(owner) && !owner.cancelled && rt.tabAlive(owner),
      // Built once, after the native run id exists, from the frozen request.
      prompt: (runId) => (owner.promptText ??= canvasTurnPrompt({ request, title: owner.title, runId })),
      onBound: (runId) => {
        const signals = createCanvasRunSignals(request.projectId, runId);
        owner.signals = signals;
        listeners.bind(signals);
        rt.publish(owner);
      },
    });
    owner.scope = made.owner;
    owner.closeNow = made.closeNow;
    let handle: AgentTurnHandle;
    try {
      handle = await startAgentTurn(
        made.scope, request.harnessId, request.modelId || 'default', '',
        (progress) => {
          if (!rt.authority(owner) || owner.settleStarted) return;
          rt.update((current) => current.run
            ? { ...current, run: { ...current.run, activities: appendTurnActivity(current.run.activities, progress) } }
            : current);
        },
        (decision) => {
          if (!rt.authority(owner) || owner.settleStarted) return;
          rt.update((current) => current.run
            ? { ...current, run: { ...current.run, decisions: [
              ...current.run.decisions.filter((item) => item.nativeRequestId !== decision.nativeRequestId), decision,
            ].slice(-64) } }
            : current);
          rt.publish(owner);
        },
      );
    } catch (error) {
      await settle.afterStartFailure(owner, error);
      return;
    }
    owner.handle = handle;
    if (!rt.nativeAllowed(owner)) handle.release(); // account retired: native owns cleanup
    else if (owner.cancelled) { await settle.terminate(owner); return; }
    await settle.settle(owner, await handle.settled);
  }, [rt, settle]);
}
