import { useCallback } from 'react';

import { execReadPlan } from '../../api/disk.js';
import type { PlanDetail } from '../../model/contracts.js';
import { draftPlanUpdatesFocus } from '../runtime/draft-plan-updates-focus.js';
import type { AIActivity, AIProposal } from '../model/plan-agent.js';
import { describeRefusal, type CanvasApi } from '../../../workspace/documents/canvas/public.js';
import { resolveFixTarget, targetedFixPrompt } from '../runtime/plan-targeted-fix.js';
import { planTurnScope, runAgentTurn } from '../../../conversations/transcript/agent-turn/public.js';
import type { PlanWorktreeBinding } from '../../model/runtime.js';
import type { PlanDocument } from './usePlanDocument.js';
import type { PlanStatusSlot } from '../model/plan-status.js';

/** Owns mediated plan proposal writes and targeted review-finding repairs. */
export function usePlanAgentProposal({
  agents,
  binding,
  detail,
  document,
  editorRef,
  proposal,
  reportError,
  selectedAgent,
  selectedModel,
  setActivity,
  setProposal,
  setPublish,
}: {
  agents: readonly { harnessId: string }[];
  binding: PlanWorktreeBinding | null;
  detail: PlanDetail | null;
  document: PlanDocument;
  editorRef: React.RefObject<CanvasApi | null>;
  proposal: AIProposal | null;
  reportError: PlanStatusSlot['reportError'];
  selectedAgent: string;
  selectedModel: string;
  setActivity: React.Dispatch<React.SetStateAction<AIActivity>>;
  setProposal: React.Dispatch<React.SetStateAction<AIProposal | null>>;
  setPublish: PlanStatusSlot['setPublish'];
}) {
  const { flush, replace } = document;

  const applyProposal = useCallback(async () => {
    if (!proposal) return;
    setActivity('applying');
    try {
      const applied = await replace(
        proposal.body,
        proposal.baseDigest,
        'The plan changed before this proposal could be applied.',
      );
      if (applied) setProposal(null);
    } finally {
      setActivity('idle');
    }
  }, [proposal, replace, setActivity, setProposal]);

  const fixWithAI = useCallback(async (commentId?: string) => {
    const currentDetail = detail;
    if (!binding || !currentDetail || !selectedAgent || !selectedModel) return;
    const comment = commentId ? currentDetail.comments.find((item) => item.id === commentId) : undefined;
    const sourceRun = comment?.aiRunId
      ? currentDetail.reviewRuns.find((run) => run.id === comment.aiRunId)
      : currentDetail.reviewRuns.find((run) =>
          run.state === 'succeeded' && run.planRevisionId === currentDetail.plan.confirmedPlanRevisionId);
    const harnessId = sourceRun?.harnessId ?? selectedAgent;
    const modelId = sourceRun?.modelId ?? selectedModel;
    if (!agents.some((agent) => agent.harnessId === harnessId)) {
      setPublish({ kind: 'error', message: 'That review agent is no longer available. Choose another agent to continue.' });
      return;
    }
    const settled = await flush();
    if (!settled) return;
    const baseDigest = settled.digest;

    // Resolve before the turn starts, so the hash guards against edits made while it runs.
    const target = resolveFixTarget(editorRef.current, comment);
    setActivity('fixing');
    try {
      if (comment && target) {
        if (!binding.repositoryId) throw new Error("Open this plan's repository in Exec, then try again.");
        const replacement = (await runAgentTurn(
          planTurnScope(binding.planId, binding.repositoryId),
          harnessId,
          modelId,
          targetedFixPrompt(comment, target),
        )).replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/, '').trim();
        if (!replacement) throw new Error('The AI proposal came back empty.');
        const applied = editorRef.current?.applyEdits([
          { op: 'replaceBlock', address: target.address, hash: target.hash, text: replacement },
        ]);
        if (applied && !applied.ok) setPublish({ kind: 'error', message: describeRefusal(applied.refusal) });
        return;
      }

      const focus = comment
        ? `Address this review comment:\nSection: ${comment.anchorSection}\nSelection: ${comment.anchorSelection}\nComment: ${comment.body}\nSuggested direction: ${comment.suggestedFix ?? 'Use your best judgment.'}`
        : draftPlanUpdatesFocus(currentDetail);
      if (!binding.repositoryId) throw new Error("Open this plan's repository in Exec, then try again.");
      const proposalBody = await runAgentTurn(planTurnScope(binding.planId, binding.repositoryId), harnessId, modelId, [
        'Prepare a mediated proposal for the mutable Exec plan draft.',
        focus,
        'Return the complete proposed markdown plan in your response.',
        'Do not modify any file and do not include commentary outside the markdown plan.',
        'Current plan:',
        settled.body,
      ].join('\n\n'));
      const current = await execReadPlan(currentDetail.plan.id);
      if (current.digest !== baseDigest) throw new Error('The plan changed while the proposal was being prepared.');
      const body = proposalBody.replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/, '').trim();
      if (!body) throw new Error('The AI proposal came back empty.');
      setProposal({ body, baseDigest, harnessId, modelId });
    } catch (error) {
      reportError(error, 'The AI proposal could not finish.');
    } finally {
      setActivity('idle');
    }
  }, [agents, binding, detail, editorRef, flush, reportError, selectedAgent, selectedModel, setActivity, setProposal, setPublish]);

  return { applyProposal, fixWithAI };
}
