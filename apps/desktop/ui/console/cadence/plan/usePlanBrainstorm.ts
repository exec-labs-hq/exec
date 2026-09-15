/**
 * Runs one read-only planning turn and applies only the returned Markdown.
 *
 * The agent works in the registered repository under the native plan policy.
 * It never edits the plan or repository. A complete updated plan returned by
 * the turn is classified here: additive changes are digest-guarded into the
 * local draft, while rewrites become an explicit proposal.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { LeaveDecision } from "../../navigation-guard.js";
import type { PlanDetail } from "../../../shared/plan-types.js";
import type { PlanWorktreeBinding } from "../CadenceProvider.js";
import { planTurnScope, startAgentTurn, type AgentTurnHandle } from "../../agent-turn.js";
import { classifyAgentEdit, exceedsPlanBodyLimit, firstHeading } from "./plan-append.js";
import type { PlanDocument } from "./usePlanDocument.js";
import { errorMessage } from "../../../shared/operations.js";

type Phase = "idle" | "running" | "recovering";

interface PendingStart {
  cancelled: "stopped" | "abandoned" | null;
}

export interface BrainstormRecovery {
  kind: "stop-failed";
  message: string;
  retryLabel: string;
  onRetry: () => void;
  onKeepAgentText: null;
}

export interface BrainstormResult {
  activity: string | null;
  proposal: { body: string; baseDigest: string } | null;
}

export interface PlanBrainstorm {
  isWorking: boolean;
  notice: string | null;
  recovery: BrainstormRecovery | null;
  clearNotice: () => void;
  run: (
    prompt: string,
    anchorSection: string | null,
    onAdmitted: () => void,
  ) => Promise<BrainstormResult | null>;
  stop: () => Promise<void>;
  requestLeave: () => Promise<LeaveDecision>;
}

function buildPrompt(body: string, anchorSection: string | null, prompt: string): string {
  return [
    "You are extending an existing Exec plan.",
    "Return the complete updated markdown plan in your response.",
    "Do not rewrite, reword, reorder, or delete any existing line.",
    "Do not explain your reasoning. Do not answer in prose.",
    "Do not modify any file. If you have nothing to add, return the original plan unchanged.",
    anchorSection
      ? `Add your content under the "${anchorSection}" section.`
      : "Append your content as a new section at the end of the document.",
    "",
    `The request: ${prompt}`,
    "",
    "Current plan:",
    body,
  ].join("\n");
}

function markdownResponse(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("```")
    ? trimmed.replace(/^```(?:markdown|md)?\s*/i, "").replace(/\s*```$/, "")
    : trimmed;
}

export function usePlanBrainstorm({
  detail,
  binding,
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
  const [phase, setPhase] = useState<Phase>("idle");
  const [notice, setNotice] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<BrainstormRecovery | null>(null);
  const handleRef = useRef<AgentTurnHandle | null>(null);
  const pendingStartRef = useRef<PendingStart | null>(null);
  const stoppedRef = useRef(false);
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;
  const { flush, replace } = document;
  const agentName = harnessId || "The agent";

  const enter = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);
  const currentPhase = useCallback((): Phase => phaseRef.current, []);

  const releaseIfClosed = useCallback(() => {
    if (handleRef.current && !handleRef.current.isClosed()) return;
    handleRef.current = null;
  }, []);

  const terminate = useCallback(async (handle: AgentTurnHandle): Promise<void> => {
    try {
      await handle.stop();
      releaseIfClosed();
      setRecovery(null);
      setNotice("Stopped. The plan is unchanged.");
      enter("idle");
    } catch {
      setNotice(null);
      setRecovery({
        kind: "stop-failed",
        message: `${agentName} couldn't be stopped, so this plan is locked until it is.`,
        retryLabel: "Try stopping again",
        onRetry: () => void terminate(handle),
        onKeepAgentText: null,
      });
      enter("recovering");
    }
  }, [agentName, enter, releaseIfClosed]);

  const run = useCallback(async (
    prompt: string,
    anchorSection: string | null,
    onAdmitted: () => void,
  ): Promise<BrainstormResult | null> => {
    if (!detail || !binding?.repositoryId || !harnessId || !modelId || phaseRef.current !== "idle") {
      return null;
    }
    const settled = await flush();
    if (!settled) return null;
    const baseline = settled.body;
    const baseDigest = settled.digest;
    const pendingStart: PendingStart = { cancelled: null };
    pendingStartRef.current = pendingStart;
    stoppedRef.current = false;
    setNotice(null);
    setRecovery(null);
    enter("running");

    try {
      const handle = await startAgentTurn(
        planTurnScope(detail.plan.id, binding.repositoryId),
        harnessId,
        modelId,
        buildPrompt(baseline, anchorSection, prompt),
      );
      if (pendingStart.cancelled === "abandoned") {
        await handle.stop().catch(() => handle.release());
        return null;
      }
      handleRef.current = handle;
      if (pendingStart.cancelled === "stopped") {
        await terminate(handle);
        return null;
      }
      onAdmitted();

      const termination = await handle.settled;
      if (termination.kind === "uncontrolled") {
        await terminate(handle);
        return null;
      }
      if (termination.kind === "stopped" || stoppedRef.current) return null;
      releaseIfClosed();
      if (termination.kind === "failed") {
        setNotice(termination.message);
        enter("idle");
        return null;
      }

      const next = markdownResponse(handle.outputText());
      if (!next) {
        setNotice(`${agentName} couldn't finish. Try again.`);
        enter("idle");
        return null;
      }
      if (exceedsPlanBodyLimit(next)) {
        setNotice(`${agentName} wrote more than a plan can hold.`);
        enter("idle");
        return null;
      }
      if (stoppedRef.current || currentPhase() !== "running") return null;

      const change = classifyAgentEdit(baseline, next);
      if (change.kind === "unchanged") {
        setNotice(`${agentName} had nothing to add`);
        enter("idle");
        return { activity: null, proposal: null };
      }
      if (change.kind === "rewrite") {
        setNotice(`${agentName} proposed changes to this plan`);
        enter("idle");
        return {
          activity: null,
          proposal: { body: next, baseDigest },
        };
      }
      if (!(await replace(next, baseDigest, "Couldn't apply what the agent wrote."))) {
        enter("idle");
        return null;
      }
      const section = firstHeading(change.text);
      const summary = section ? `added "${section}"` : "added to this plan";
      setNotice(`${agentName} ${summary}`);
      enter("idle");
      return { activity: summary, proposal: null };
    } catch (error) {
      if (!stoppedRef.current) {
        setNotice(errorMessage(error, `${agentName} couldn't finish. Try again.`));
        enter("idle");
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
    releaseIfClosed,
    replace,
    terminate,
  ]);

  const stop = useCallback(async () => {
    stoppedRef.current = true;
    const handle = handleRef.current;
    if (!handle) {
      if (pendingStartRef.current) pendingStartRef.current.cancelled = "stopped";
      return;
    }
    await terminate(handle);
  }, [terminate]);

  const requestLeave = useCallback(async (): Promise<LeaveDecision> => {
    if (phaseRef.current === "idle") return "allow";
    await stop();
    return currentPhase() === "idle" ? "allow" : "termination_unknown";
  }, [currentPhase, stop]);

  useEffect(() => () => {
    if (pendingStartRef.current) pendingStartRef.current.cancelled = "abandoned";
    const handle = handleRef.current;
    if (!handle) return;
    handleRef.current = null;
    void handle.stop().catch(() => handle.release());
  }, []);

  return {
    isWorking: phase !== "idle",
    notice,
    recovery,
    clearNotice: () => setNotice(null),
    run,
    stop,
    requestLeave,
  };
}
