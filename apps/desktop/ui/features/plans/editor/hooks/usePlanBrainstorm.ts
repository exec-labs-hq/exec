import { useCallback } from 'react';

import type { LeaveDecision } from '../../../../components/navigation-guard/public.js';
import { planTurnScope, startAgentTurn } from '../../../conversations/transcript/agent-turn/public.js';
import type { PlanWorktreeBinding } from '../../model/runtime.js';
import { classifyAgentEdit, exceedsPlanBodyLimit, firstHeading } from '../model/plan-append.js';
import type { PlanDocument } from './usePlanDocument.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import type { PlanDetail } from '../../model/contracts.js';
import type { BrainstormResult, PlanBrainstorm } from '../model/brainstorm.js';
import { buildBrainstormPrompt, markdownResponse } from '../runtime/brainstorm-prompt.js';
import { usePlanBrainstormSession } from './usePlanBrainstormSession.js';

export type {
  BrainstormRecovery,
  BrainstormResult,
  PlanBrainstorm,
} from '../model/brainstorm.js';

/** Runs a read-only plan turn and returns only a digest-guarded append or mediated proposal. */
export function usePlanBrainstorm({
  binding,
  detail,
  document,
  harnessId,
  modelId,
}: {
  detail: PlanDetail | null;
  binding: PlanWorktreeBinding | null;
  document: PlanDocument;
  harnessId: string;
  modelId: string;
}): PlanBrainstorm {
  const { flush, replace } = document;
  const agentName = harnessId || 'The agent';
  const {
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
  } = usePlanBrainstormSession(agentName);

  const run = useCallback(async (
    prompt: string,
    anchorSection: string | null,
    onAdmitted: () => void,
  ): Promise<BrainstormResult | null> => {
    if (!detail || !binding?.repositoryId || !harnessId || !modelId || phaseRef.current !== 'idle') {
      return null;
    }
    const settled = await flush();
    if (!settled) return null;
    const baseline = settled.body;
    const baseDigest = settled.digest;
    const pendingStart = { cancelled: null as 'stopped' | 'abandoned' | null };
    pendingStartRef.current = pendingStart;
    stoppedRef.current = false;
    setNotice(null);
    setRecovery(null);
    enter('running');

    try {
      const handle = await startAgentTurn(
        planTurnScope(detail.plan.id, binding.repositoryId),
        harnessId,
        modelId,
        buildBrainstormPrompt(baseline, anchorSection, prompt),
      );
      if (pendingStart.cancelled === 'abandoned') {
        await handle.stop().catch(() => handle.release());
        return null;
      }
      handleRef.current = handle;
      if (pendingStart.cancelled === 'stopped') {
        await terminate(handle);
        return null;
      }
      onAdmitted();

      const termination = await handle.settled;
      if (termination.kind === 'uncontrolled') {
        await terminate(handle);
        return null;
      }
      if (termination.kind === 'stopped' || stoppedRef.current) return null;
      releaseIfClosed();
      if (termination.kind === 'failed') {
        setNotice(termination.message);
        enter('idle');
        return null;
      }

      const next = markdownResponse(handle.outputText());
      if (!next) {
        setNotice(`${agentName} couldn't finish. Try again.`);
        enter('idle');
        return null;
      }
      if (exceedsPlanBodyLimit(next)) {
        setNotice(`${agentName} wrote more than a plan can hold.`);
        enter('idle');
        return null;
      }
      if (stoppedRef.current || currentPhase() !== 'running') return null;

      const change = classifyAgentEdit(baseline, next);
      if (change.kind === 'unchanged') {
        setNotice(`${agentName} had nothing to add`);
        enter('idle');
        return { activity: null, proposal: null };
      }
      if (change.kind === 'rewrite') {
        setNotice(`${agentName} proposed changes to this plan`);
        enter('idle');
        return { activity: null, proposal: { body: next, baseDigest } };
      }
      if (!(await replace(next, baseDigest, "Couldn't apply what the agent wrote."))) {
        enter('idle');
        return null;
      }
      const section = firstHeading(change.text);
      const summary = section ? `added "${section}"` : 'added to this plan';
      setNotice(`${agentName} ${summary}`);
      enter('idle');
      return { activity: summary, proposal: null };
    } catch (error) {
      if (!stoppedRef.current) {
        setNotice(errorMessage(error, `${agentName} couldn't finish. Try again.`));
        enter('idle');
      }
      return null;
    } finally {
      if (pendingStartRef.current === pendingStart) pendingStartRef.current = null;
      releaseIfClosed();
    }
  }, [
    agentName,
    binding,
    currentPhase,
    detail,
    enter,
    flush,
    harnessId,
    modelId,
    pendingStartRef,
    phaseRef,
    releaseIfClosed,
    replace,
    setNotice,
    setRecovery,
    stoppedRef,
    terminate,
  ]);

  const requestLeave = useCallback(async (): Promise<LeaveDecision> => {
    if (phaseRef.current === 'idle') return 'allow';
    await stop();
    return currentPhase() === 'idle' ? 'allow' : 'termination_unknown';
  }, [currentPhase, phaseRef, stop]);

  return {
    isWorking: phase !== 'idle',
    notice,
    recovery,
    clearNotice: () => setNotice(null),
    run,
    stop,
    requestLeave,
  };
}
