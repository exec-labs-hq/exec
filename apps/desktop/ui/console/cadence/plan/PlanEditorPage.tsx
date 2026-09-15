/**
 * The live plan.md editor.
 *
 * Raw markdown on disk is the source of truth: this surface edits it in the
 * CodeMirror live-preview canvas and Confirm publishes it disk-first to the
 * plan's worktree, then indexes it. The checklist is parsed from the confirmed
 * document, so one implementation/verification item is one sub-plan.
 *
 * This file composes and holds no IO. Each concern has one owner, and `usePlanDocument` alone writes
 * plan.md.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@astryxdesign/core/Button";
import { useUser } from "@clerk/react";
import type { CanvasApi } from "../../editor/canvas/index.js";
import type { PreviewApi } from "../../editor/MarkdownPreview.js";
import { type DocumentMode } from "../../editor/DocumentToolbar.js";
import { planKey as planKeyFor } from "../plan-identity.js";
import { usePlanOutline } from "./usePlanOutline.js";
import type { RemotePlan } from "../../../shared/plan-types.js";
import { useCadence } from "../CadenceProvider.js";
import { useLeaveGuard, type LeaveDecision } from "../../navigation-guard.js";
import { PlanCommentsPanel } from "./PlanCommentsPanel.js";
import { PlanComposer, type ComposerMode } from "./PlanComposer.js";
import { PlanContentsMenu } from "./PlanContentsMenu.js";
import { PlanDocument } from "./PlanDocument.js";
import { PlanHeader } from "./PlanHeader.js";
import { PlanProposal } from "./PlanProposal.js";
import {
  formatAttachmentsForSubmit,
  mergeAttachments,
  removeAttachment,
  type PromptAttachment,
} from "../../prompt-attachments.js";
import { PlanRail } from "./PlanRail.js";
import { PlanSkeleton } from "./PlanSkeleton.js";
import { usePlanReview } from "./usePlanReview.js";
import { PlanRunModal } from "./PlanRunModal.js";
import type { PlanImplementationRequest } from "./plan-run.js";
import { usePlanAgent } from "./usePlanAgent.js";
import { usePlanBrainstorm } from "./usePlanBrainstorm.js";
import { threadAsPrompt, type CommentThread } from "./plan-comments.js";
import { planThreadHandoff } from "./plan-agent-context.js";
import { usePlanTerminalAgent } from "./usePlanTerminalAgent.js";
import type { TerminalPromptAgent } from "../../terminal-prompt.js";
import { usePlanDetail } from "./usePlanDetail.js";
import { usePlanDocument } from "./usePlanDocument.js";
import { usePlanComments } from "./usePlanComments.js";
import { usePlanPublish } from "./usePlanPublish.js";
import { usePlanStatus } from "./plan-status.js";
import { errorMessage } from "../../../shared/operations.js";
import { usePlanRun } from "./usePlanRun.js";
import { useOpenCommentsRunToast } from "./useOpenCommentsRunToast.js";

export function PlanEditorPage({
  planId,
  onNavigate,
  onBindPlanRepository,
  onStartPlanImplementation,
  terminalAgents = [],
  onSubmitToTerminalAgent,
  inspectorHost = null,
}: {
  planId: string;
  onNavigate: (target: string) => void;
  onBindPlanRepository: (plan: RemotePlan) => Promise<void>;
  onStartPlanImplementation: (request: PlanImplementationRequest) => Promise<void>;
  /** Terminal agents startable in this workspace, and how to reach one. */
  terminalAgents?: readonly TerminalPromptAgent[];
  onSubmitToTerminalAgent?: (agent: TerminalPromptAgent, text: string) => Promise<void>;
  inspectorHost?: HTMLElement | null;
}): React.JSX.Element {
  const { organizationId, getPlanBinding, refreshPlans } = useCadence();
  const { user } = useUser();
  const binding = getPlanBinding(planId);
  const status = usePlanStatus();
  const editorRef = useRef<CanvasApi | null>(null);
  // Contents follows whichever document mode is on screen.
  const previewRef = useRef<PreviewApi | null>(null);
  const planKey = useMemo(() => planKeyFor(planId), [planId]);

  const { detail, setDetail, loadError, reload } = usePlanDetail(planId);
  const document = usePlanDocument({ planId, detail });
  const [documentMode, setDocumentMode] = useState<DocumentMode>('preview');
  const publish = usePlanPublish({
    planId, organizationId, detail, binding, document, status, reload, refreshPlans,
  });
  const agent = usePlanAgent({ organizationId, detail, setDetail, binding, document, status, reload, editorRef });
  const comments = usePlanComments({ organizationId, detail, setDetail, binding, status });
  const brainstorm = usePlanBrainstorm({
    detail, binding, document,
    harnessId: agent.selectedAgent, modelId: agent.selectedModel,
  });
  const [mode, setMode] = useState<ComposerMode>("comment");
  const [repositoryBindingError, setRepositoryBindingError] = useState<string | null>(null);
  const bindRepository = useCallback(() => {
    if (!detail || binding) return;
    setRepositoryBindingError(null);
    void onBindPlanRepository(detail.plan).catch((error) => {
      setRepositoryBindingError(errorMessage(error, "Open this plan's repository in Exec, then try again."));
    });
  }, [binding, detail, onBindPlanRepository]);
  useEffect(bindRepository, [bindRepository]);
  const changeMode = useCallback((nextMode: ComposerMode): void => {
    setMode(nextMode);
    if (nextMode === "brainstorm") bindRepository();
  }, [bindRepository]);
  const [composerText, setComposerText] = useState("");
  const [composerAttachments, setComposerAttachments] = useState<PromptAttachment[]>([]);
  const terminal = usePlanTerminalAgent({ plan: detail?.plan ?? null, planKey, onSubmitToTerminalAgent });
  const [anchor, setAnchor] = useState<{ section: string; text: string } | null>(null);
  const openCommentCount = comments.threads.filter((thread) => !thread.isResolved).length;
  const outline = usePlanOutline(editorRef, previewRef);

  const handleAddPlanAttachments = useCallback((paths: string[]) => {
    setComposerAttachments((current) => mergeAttachments(current, paths));
  }, []);

  const handleRemovePlanAttachment = useCallback((id: string) => {
    setComposerAttachments((current) => removeAttachment(current, id));
  }, []);
  const reportOpenCommentsBlocked = useOpenCommentsRunToast(planId, openCommentCount);
  const isAgentBusy = agent.busy || brainstorm.isWorking;
  // Starting implementation navigates directly into the newly admitted
  // workspace. Settle this page before that route transition, so no document
  // or plan-owned agent turn can be torn down underneath the operation.
  const requestLeavePlan = useCallback(async (): Promise<LeaveDecision> => {
    const turn = await brainstorm.requestLeave();
    if (turn !== "allow") return turn;
    return (await document.requestLeave()) ? "allow" : "unsaved";
  }, [brainstorm, document]);
  const isPlanOwner = detail?.plan.ownerUserId === user?.id;
  const review = usePlanReview({ organizationId, detail, binding, userId: user?.id, isOwner: !!isPlanOwner, reload });
  const run = usePlanRun({
    plan: detail?.plan ?? null,
    isOwner: !!isPlanOwner,
    isPlanBusy: isAgentBusy || status.publish.kind === "publishing",
    hasOpenComments: openCommentCount > 0,
    harnessId: agent.selectedAgent,
    modelId: agent.selectedModel,
    onConfigureAgent: () => changeMode("brainstorm"),
    onOpenCommentsBlocked: reportOpenCommentsBlocked,
    canPrepareImplementation: publish.canPrepareImplementation,
    onPrepareImplementation: publish.prepareImplementation,
    onBeforeImplementation: async () => (await requestLeavePlan()) === "allow",
    onStartImplementation: onStartPlanImplementation,
  });
  const isReadOnly = document.phase !== "ready" || isAgentBusy || run.isSubmitting;

  useLeaveGuard(requestLeavePlan);

  // Cmd+S is an explicit save. It does the same thing autosave does, so the
  // person gets confirmation rather than a different code path.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.key !== "s") return;
      event.preventDefault();
      void document.flush();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [document]);

  const submitComposer = useCallback(() => {
    if (run.isSubmitting) return;
    const text = formatAttachmentsForSubmit(composerAttachments, composerText);
    if (!text.trim()) return;
    if (mode === "comment") {
      void comments.addComment(anchor?.section ?? "", anchor?.text ?? "", text).then((saved) => {
        if (!saved) return;
        setComposerText("");
        setComposerAttachments([]);
        setAnchor(null);
      });
      return;
    }
    // A Terminal agent takes text, not a mediated turn. The draft is cleared
    // only once the message has actually been delivered.
    if (terminal.agent) {
      void terminal.send(text).then((sent) => {
        if (!sent) return;
        setComposerText("");
        setComposerAttachments([]);
        setAnchor(null);
      });
      return;
    }
    const section = anchor?.section ?? null;
    // The composer keeps the person's words until the turn has actually been
    // admitted. Clearing first means a failed save or a refused session throws
    // away the only copy of what they asked for.
    void brainstorm.run(text, section, () => {
      setComposerText("");
      setComposerAttachments([]);
    }).then((result) => {
      if (!result) return;
      // The turn rewrote bytes a person wrote. It is already restored on disk;
      // the person decides whether the rewrite lands.
      if (result.proposal) {
        agent.presentProposal(result.proposal.body, result.proposal.baseDigest);
        return;
      }
    });
  }, [agent, anchor, brainstorm, comments, composerAttachments, composerText, mode, run.isSubmitting, terminal]);

  // Choosing a chat agent releases the Terminal agent, so two selections can
  // never both claim the next message.
  const chooseChatAgent = useCallback((harnessId: string): void => {
    terminal.release();
    agent.setSelectedAgent(harnessId);
  }, [agent, terminal]);

  // Send to agent hands the whole thread to the composer rather than starting a
  // hidden turn. The person sees the words, edits them if they want, and presses
  // Send, so nothing reaches an agent that they did not read first.
  const sendThreadToAgent = useCallback(
    (thread: CommentThread): void => {
      setAnchor({
        section: thread.root.anchorSection,
        text: thread.root.anchorSelection || thread.root.anchorSection,
      });
      // Whatever they had already typed is theirs. The thread is added below it
      // rather than over it, because losing half-written words to a button
      // press is not a trade this surface makes anywhere else either.
      // Which part of the plan is being discussed travels with the thread, in
      // one block both destinations read.
      const handoff = planThreadHandoff({
        section: thread.root.anchorSection,
        excerpt: thread.root.anchorSelection,
        thread: threadAsPrompt(thread, comments.displayNameOf),
      });
      setComposerText((current) => (current.trim() ? `${current.trimEnd()}\n\n${handoff}` : handoff));
      changeMode("brainstorm");
    },
    [changeMode, comments.displayNameOf],
  );

  // A plan that could not be loaded - either its record or its file on disk -
  // is shown as a plan that could not be loaded, with a way to try again.
  // Falling through to an editable blank document would invite someone to type
  // into a buffer with no digest behind it.
  const failure = detail ? (document.phase === "error" ? document.loadError : null) : loadError;
  if (failure) {
    return (
      <div className="grid h-full place-items-center px-6">
        <div className="flex max-w-[320px] flex-col items-center gap-3 text-center">
          <p className="type-caption text-muted-foreground">{failure}</p>
          <Button
            label="Try again"
            variant="secondary"
            size="sm"
            onClick={() => (detail ? document.retryLoad() : void reload())}
          />
        </div>
      </div>
    );
  }
  // The layout that is arriving, at the measurements it will arrive at, so
  // nothing moves when the content lands.
  if (!detail) return <PlanSkeleton />;

  // Whether Plan with AI can run, answered by the destination it is aimed at.
  const canBrainstorm = terminal.agent
    ? terminal.canSend
    : !!binding && !!agent.selectedAgent && !!agent.selectedModel;
  // A comment anchors to the confirmed plan; an unconfirmed plan has no anchor.
  const canComment = !!organizationId && !!detail.plan.confirmedPlanRevisionId;
  const commentBlocked = detail.plan.confirmedPlanRevisionId ? "Comments need a workspace connection" : "Confirm this plan before commenting";
  const submitTooltip = mode === "brainstorm"
    ? (canBrainstorm ? undefined : "Connect an agent to continue") : (canComment ? undefined : commentBlocked);

  const inspector = (
    <PlanRail
      className="h-full border-l-0 bg-transparent"
      detail={detail}
      userId={user?.id}
      hasBinding={!!binding}
      agent={agent}
      review={review}
      displayNameOf={comments.displayNameOf}
      draft={document.draft}
      headings={outline.structure.headings}
      activeHeading={outline.activeHeading}
      onSelectHeading={outline.selectHeading}
      comments={(
        <PlanCommentsPanel
          planId={detail.plan.id}
          comments={comments}
          draft={document.draft}
          editorRef={editorRef}
          onRequestWriting={() => setDocumentMode('developer')}
          canSendToAgent={(canBrainstorm || terminalAgents.length > 0) && !isAgentBusy && !run.isSubmitting}
          onSendToAgent={sendThreadToAgent}
        />
      )}
    />
  );

  return (
    <>
      <main className="flex h-full min-h-0 flex-col">
        <PlanHeader
          plan={detail.plan}
          publish={status.publish}
          draft={document.state}
          hasBinding={!!binding}
          hasOrganization={!!organizationId}
          contentDrift={document.contentDrift}
          planKey={planKey}
          onConfirm={() => void publish.confirm()}
          onRetryIndex={() => void publish.retryIndex()}
          documentMode={documentMode}
          onDocumentModeChange={setDocumentMode}
          canvas={editorRef}
          formattingDisabled={isReadOnly}
          contents={(
            <PlanContentsMenu
              headings={outline.structure.headings}
              activeHeading={outline.activeHeading}
              onSelectHeading={outline.selectHeading}
            />
          )}
          canRun={run.canRun}
          runTooltip={run.runUnavailableReason ?? "Run this plan"}
          isRunSubmitting={run.isSubmitting}
          onRun={run.show}
        />
        {agent.proposal ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
            <PlanProposal
              current={document.draft}
              proposed={agent.proposal.body}
              isBusy={agent.busy}
              onApply={() => void agent.applyProposal()}
              onDiscard={agent.discardProposal}
            />
          </div>
        ) : (
          <PlanDocument
            planId={planId}
            value={document.draft}
            // Drafts save to SQLite by (user, plan); no binding needed to edit.
            onChange={document.setDraft}
            onSelectionChange={setAnchor}
            isReadOnly={isReadOnly}
            mode={documentMode}
            editorRef={editorRef}
            previewRef={previewRef}
            onStructureChange={outline.onStructureChange}
            onActiveHeadingChange={outline.onActiveHeadingChange}
            composer={(
              <PlanComposer
                mode={mode}
                onModeChange={changeMode}
                value={composerText}
                onValueChange={(next) => {
                  setComposerText(next);
                  brainstorm.clearNotice();
                }}
                attachments={composerAttachments}
                onAddAttachments={handleAddPlanAttachments}
                onRemoveAttachment={handleRemovePlanAttachment}
                anchor={anchor}
                onClearAnchor={() => setAnchor(null)}
                agents={agent.agents}
                agentSelectionAvailable={!!binding}
                agentSelectionPreparing={false}
                agentSelectionError={repositoryBindingError}
                onRetryAgentSelection={bindRepository}
                selectedAgent={agent.selectedAgent}
                onAgentChange={chooseChatAgent}
                models={agent.models}
                modelsLoading={agent.modelsLoading}
                modelsLoadFailed={agent.modelsLoadFailed}
                onRetryModels={agent.retryModels}
                selectedModel={agent.selectedModel}
                onModelChange={agent.setSelectedModel}
                terminalAgents={terminalAgents}
                terminalAgent={terminal.agent}
                onTerminalAgentChange={terminal.choose}
                isAgentWorking={brainstorm.isWorking}
                // Recovery is document state, not composer state. It remains
                // visible and keeps its measured clearance in either mode.
                recovery={brainstorm.recovery}
                // A disabled control raises no hover tooltip, so state it here.
                notice={mode === "brainstorm" ? (terminal.error ?? brainstorm.notice)
                  : composerText.trim() && !canComment ? commentBlocked : null}
                canSubmit={
                  (composerText.trim().length > 0 || composerAttachments.length > 0)
                  && !isAgentBusy
                  && !run.isSubmitting
                  && (mode === "comment" ? canComment : canBrainstorm)
                }
                submitTooltip={submitTooltip}
                onSubmit={submitComposer}
                onStop={() => void brainstorm.stop()}
                onOpenAgentSettings={() => onNavigate("settings:agents")}
              />
            )}
          />
        )}
      </main>
      {inspectorHost ? createPortal(inspector, inspectorHost) : null}
      <PlanRunModal
        open={run.open}
        hasAgentSelection={run.hasAgentSelection}
        canPrepareImplementation={publish.canPrepareImplementation}
        isSubmitting={run.isSubmitting}
        error={run.error}
        onClose={run.close}
        onConfigureAgent={run.configureAgent}
        onSubmit={run.submit}
      />
    </>
  );
}
