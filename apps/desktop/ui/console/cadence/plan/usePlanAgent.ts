/**
 * The plan's own agent: which one, and the mediated proposals it drafts.
 *
 * Review is deliberately not here. It belongs to `usePlanReview` and, beyond
 * submission, to the native coordinator - a review outlives this surface, so a
 * page that happens to be closed must not be able to affect it.
 *
 * A proposal is written to its own file and shown as a diff before anything
 * reaches plan.md, so an agent's opinion never becomes the document without a
 * person saying so.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useUser } from "@clerk/react";
import {
  execReadPlan,
  getHarnessInventory,
  getPlanHarnessModels,
  onReviewChanged,
} from "../../../shared/ipc.js";
import type {
  HarnessInventoryItem,
  HarnessModel,
} from "../../../../../../packages/core/src/harness-host/protocol.js";
import type { PlanComment, PlanDetail } from "../../../shared/plan-types.js";
import { currentReviewFindings } from "./plan-notes.js";
import { resolveFixTarget, targetedFixPrompt } from "./plan-targeted-fix.js";
import { describeRefusal, type CanvasApi } from "../../editor/canvas/index.js";
import type { PlanWorktreeBinding } from "../CadenceProvider.js";
import { planTurnScope, runAgentTurn } from "../../agent-turn.js";
import type { PlanDocument } from "./usePlanDocument.js";
import type { PlanStatusSlot } from "./plan-status.js";

/**
 * What the plan-owned agent is doing right now.
 *
 * `reviewing` is deliberately absent: a review outlives this surface and is
 * reported by durable state, so representing it as local activity would let a
 * page that happens to be closed look like it stopped the work.
 */
export type AIActivity = "idle" | "fixing" | "applying";

/**
 * The instruction behind `Draft plan updates`.
 *
 * Two properties make this a mediation rather than a merge. The findings are
 * listed in one deterministic order - severity, then submitted reviewer order,
 * then id - so the same batch always produces the same request. And no reviewer
 * outranks another: where two disagree, the synthesizer is told to say so and
 * leave that part of the plan alone, because silently picking a winner would
 * hide a disagreement a person needs to settle.
 */
function draftPlanUpdatesFocus(detail: PlanDetail): string {
  const findings = currentReviewFindings(
    detail.comments,
    detail.reviewRuns,
    detail.plan.confirmedPlanRevisionId,
  );
  const orderOf = (comment: PlanComment): number =>
    detail.reviewRuns.find((run) => run.id === comment.aiRunId)?.reviewerOrder ?? 0;
  const rank = (comment: PlanComment): number =>
    comment.severity === "high" ? 0 : comment.severity === "med" ? 1 : 2;
  const ordered = [...findings].sort((left, right) =>
    rank(left) - rank(right)
    || orderOf(left) - orderOf(right)
    || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

  if (ordered.length === 0) return "Address all current AI review comments for this plan.";
  return [
    "Address these AI review comments on the confirmed plan.",
    "No reviewer has precedence. Where two comments conflict, name the disagreement in the plan and leave that region unchanged, unless you can produce and explain a resolution compatible with both.",
    ...ordered.map((finding, index) => [
      `${index + 1}. [${finding.severity ?? "low"}] ${finding.anchorSection || "Plan"}`,
      finding.anchorSelection ? `   Selection: ${finding.anchorSelection}` : null,
      `   Comment: ${finding.body}`,
      finding.suggestedFix ? `   Suggested direction: ${finding.suggestedFix}` : null,
    ].filter(Boolean).join("\n")),
  ].join("\n");
}

export interface AIProposal {
  body: string;
  baseDigest: string;
  harnessId: string;
  modelId: string;
}

export interface PlanAgent {
  agents: HarnessInventoryItem[];
  models: HarnessModel[];
  modelsLoading: boolean;
  modelsLoadFailed: boolean;
  retryModels: () => void;
  selectedAgent: string;
  setSelectedAgent: (harnessId: string) => void;
  selectedModel: string;
  setSelectedModel: (modelId: string) => void;
  activity: AIActivity;
  busy: boolean;
  proposal: AIProposal | null;
  /**
   * Put an agent-authored draft in front of the person. Used when a brainstorm
   * turn rewrote existing bytes instead of only adding, which is the one path
   * that must never apply itself.
   */
  presentProposal: (body: string, baseDigest: string) => void;
  discardProposal: () => void;
  applyProposal: () => Promise<void>;
  fixWithAI: (commentId?: string) => Promise<void>;
}

export function usePlanAgent({
  organizationId,
  detail,
  setDetail,
  binding,
  document,
  status,
  reload,
  editorRef,
}: {
  organizationId: string | null;
  detail: PlanDetail | null;
  setDetail: (next: PlanDetail) => void;
  binding: PlanWorktreeBinding | null;
  document: PlanDocument;
  status: PlanStatusSlot;
  reload: () => Promise<void>;
  /** The live canvas, for resolving a finding to one addressable block. */
  editorRef: React.RefObject<CanvasApi | null>;
}): PlanAgent {
  const { user } = useUser();
  const [agents, setAgents] = useState<HarnessInventoryItem[]>([]);
  const [modelsByHarness, setModelsByHarness] = useState<Record<string, HarnessModel[]>>({});
  const modelsByHarnessRef = useRef<Record<string, HarnessModel[]>>({});
  const [modelsLoadingFor, setModelsLoadingFor] = useState<string | null>(null);
  const [modelLoadFailedFor, setModelLoadFailedFor] = useState<string | null>(null);
  const [selectedAgent, setSelectedAgent] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const selectedAgentRef = useRef(selectedAgent);
  selectedAgentRef.current = selectedAgent;
  const [activity, setActivity] = useState<AIActivity>("idle");
  const [proposal, setProposal] = useState<AIProposal | null>(null);
  const busy = activity !== "idle";
  const { setPublish, reportError } = status;
  const { flush, replace } = document;
  const isOwner = !!detail && detail.plan.ownerUserId === user?.id;
  const selectedHarness = agents.find((agent) => agent.harnessId === selectedAgent) ?? null;
  const models = selectedAgent
    ? modelsByHarness[selectedAgent] ?? selectedHarness?.models ?? []
    : [];
  const modelsLoading = modelsLoadingFor === selectedAgent;
  const modelsLoadFailed = modelLoadFailedFor === selectedAgent;

  // Native owns every review's lifetime, so this surface only has to notice
  // that durable state moved. There is deliberately no recovery effect here:
  // reconciling a review the renderer did not start, and cannot prove is dead,
  // was how an interrupted run got settled from a page that happened to be open.
  useEffect(() => {
    if (!detail || !isOwner) return;
    const planId = detail.plan.id;
    let cancelled = false;
    const unlisten = onReviewChanged((change) => {
      if (cancelled || change.scope !== "plan" || change.scopeId !== planId) return;
      void reload().catch(() => undefined);
    });
    return () => {
      cancelled = true;
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
    // Only the plan identity matters. Re-subscribing on every detail refresh
    // would tear the listener down in the middle of the batch it is watching.
  }, [detail?.plan.id, isOwner, reload]);

  useEffect(() => {
    if (!detail || !isOwner) return;
    const reviewRuns = detail.reviewRuns;
    let cancelled = false;
    void getHarnessInventory().then((inventory) => {
      if (cancelled) return;
      const ready = inventory.items.filter((item) => item.readiness === "ready" && item.enabled === true);
      setAgents(ready);
      const latest = reviewRuns.find((run) => run.state === "succeeded");
      const next = latest && ready.some((item) => item.harnessId === latest.harnessId)
        ? latest.harnessId
        : ready[0]?.harnessId ?? "";
      setSelectedAgent((current) => current && ready.some((item) => item.harnessId === current) ? current : next);
    }).catch(() => setAgents([]));
    return () => { cancelled = true; };
  }, [detail, isOwner]);

  const loadModels = useCallback((harnessId: string, force = false): void => {
    if (!binding) return;
    const harness = agents.find((agent) => agent.harnessId === harnessId);
    if (!harness
      || harness.capabilities.modelSelection === "none"
      || harness.capabilities.modelSelection === "native_default_only"
      || (!force && modelsByHarnessRef.current[harnessId] !== undefined)) return;

    setModelLoadFailedFor((current) => current === harnessId ? null : current);
    setModelsLoadingFor(harnessId);
    if (!binding.repositoryId) return;
    void getPlanHarnessModels(binding.planId, binding.repositoryId, harnessId)
      .then((result) => {
        const loaded = result.models;
        modelsByHarnessRef.current = { ...modelsByHarnessRef.current, [harnessId]: loaded };
        setModelsByHarness(modelsByHarnessRef.current);
        setModelLoadFailedFor((current) => current === harnessId ? null : current);
        if (selectedAgentRef.current === harnessId) {
          setSelectedModel((current) => current && loaded.some((model) => model.id === current)
            ? current
            : loaded.find((model) => model.isDefault)?.id ?? loaded[0]?.id ?? "");
        }
      })
      .catch(() => {
        setModelLoadFailedFor(harnessId);
      })
      .finally(() => {
        setModelsLoadingFor((current) => current === harnessId ? null : current);
      });
  }, [agents, binding]);

  useEffect(() => {
    if (!selectedAgent) {
      setSelectedModel("");
      return;
    }
    const available = modelsByHarnessRef.current[selectedAgent]
      ?? agents.find((agent) => agent.harnessId === selectedAgent)?.models
      ?? [];
    setSelectedModel((current) => current && available.some((model) => model.id === current)
      ? current
      : available.find((model) => model.isDefault)?.id ?? available[0]?.id ?? "");
    loadModels(selectedAgent);
  }, [agents, loadModels, selectedAgent]);

  const chooseAgent = useCallback((harnessId: string): void => {
    if (harnessId === selectedAgent) return;
    const nextModels = modelsByHarnessRef.current[harnessId]
      ?? agents.find((item) => item.harnessId === harnessId)?.models
      ?? [];
    setSelectedModel(nextModels.find((model) => model.isDefault)?.id ?? nextModels[0]?.id ?? "");
    setSelectedAgent(harnessId);
  }, [agents, selectedAgent]);

  const retryModels = useCallback((): void => {
    if (selectedAgent) loadModels(selectedAgent, true);
  }, [loadModels, selectedAgent]);

  const applyProposal = useCallback(async () => {
    if (!proposal) return;
    setActivity("applying");
    try {
      const applied = await replace(
        proposal.body,
        proposal.baseDigest,
        "The plan changed before this proposal could be applied.",
      );
      if (applied) setProposal(null);
    } finally {
      setActivity("idle");
    }
  }, [proposal, replace]);

  const fixWithAI = useCallback(async (commentId?: string) => {
    const currentDetail = detail;
    if (!binding || !currentDetail || !selectedAgent || !selectedModel) return;
    const comment = commentId ? currentDetail.comments.find((item) => item.id === commentId) : undefined;
    const sourceRun = comment?.aiRunId
      ? currentDetail.reviewRuns.find((run) => run.id === comment.aiRunId)
      : currentDetail.reviewRuns.find((run) =>
          run.state === "succeeded" && run.planRevisionId === currentDetail.plan.confirmedPlanRevisionId);
    const harnessId = sourceRun?.harnessId ?? selectedAgent;
    const modelId = sourceRun?.modelId ?? selectedModel;
    if (!agents.some((agent) => agent.harnessId === harnessId)) {
      setPublish({ kind: "error", message: "That review agent is no longer available. Choose another agent to continue." });
      return;
    }
    const settled = await flush();
    if (!settled) return;
    const baseDigest = settled.digest;

    // Captured before the turn starts. Resolving after would validate against a
    // document the person may have edited in the meantime, which is exactly the
    // race the hash exists to catch.
    const target = resolveFixTarget(editorRef.current, comment);

    setActivity("fixing");
    try {
      if (comment && target) {
        if (!binding.repositoryId) throw new Error("Open this plan's repository in Exec, then try again.");
        const replacement = (await runAgentTurn(
          planTurnScope(binding.planId, binding.repositoryId),
          harnessId,
          modelId,
          targetedFixPrompt(comment, target),
        )).replace(/^```(?:markdown|md)?\s*/i, "").replace(/\s*```$/, "").trim();
        if (!replacement) throw new Error("The AI proposal came back empty.");
        const applied = editorRef.current?.applyEdits([
          { op: "replaceBlock", address: target.address, hash: target.hash, text: replacement },
        ]);
        // A refusal is a normal outcome, not a fault: the person edited that
        // block while the agent was working, and their bytes win. Say so, and
        // leave the document exactly as they left it.
        if (applied && !applied.ok) setPublish({ kind: "error", message: describeRefusal(applied.refusal) });
        return;
      }

      const focus = comment
        ? `Address this review comment:\nSection: ${comment.anchorSection}\nSelection: ${comment.anchorSelection}\nComment: ${comment.body}\nSuggested direction: ${comment.suggestedFix ?? "Use your best judgment."}`
        : draftPlanUpdatesFocus(currentDetail);
      if (!binding.repositoryId) throw new Error("Open this plan's repository in Exec, then try again.");
      const proposalBody = await runAgentTurn(planTurnScope(binding.planId, binding.repositoryId), harnessId, modelId, [
        "Prepare a mediated proposal for the mutable Exec plan draft.",
        focus,
        "Return the complete proposed markdown plan in your response.",
        "Do not modify any file and do not include commentary outside the markdown plan.",
        "Current plan:",
        settled.body,
      ].join("\n\n"));
      const current = await execReadPlan(currentDetail.plan.id);
      if (current.digest !== baseDigest) throw new Error("The plan changed while the proposal was being prepared.");
      const body = proposalBody.replace(/^```(?:markdown|md)?\s*/i, "").replace(/\s*```$/, "").trim();
      if (!body) throw new Error("The AI proposal came back empty.");
      setProposal({ body, baseDigest, harnessId, modelId });
    } catch (error) {
      reportError(error, "The AI proposal could not finish.");
    } finally {
      setActivity("idle");
    }
  }, [agents, binding, detail, editorRef, flush, reportError, selectedAgent, selectedModel, setPublish]);

  return {
    agents, models, modelsLoading, modelsLoadFailed, retryModels,
    selectedAgent, setSelectedAgent: chooseAgent, selectedModel, setSelectedModel,
    activity, busy, proposal,
    presentProposal: (body, baseDigest) =>
      setProposal({ body, baseDigest, harnessId: selectedAgent, modelId: selectedModel }),
    discardProposal: () => setProposal(null),
    applyProposal, fixWithAI,
  };
}
