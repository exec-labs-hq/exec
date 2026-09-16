import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useUser } from '@clerk/react';
import type { CanvasApi } from '../../../workspace/documents/canvas/public.js';
import type { PreviewApi } from '../../../workspace/documents/markdown/public.js';
import type { DocumentMode } from '../../../workspace/documents/toolbar/public.js';
import { formatAttachmentsForSubmit, mergeAttachments, removeAttachment, type PromptAttachment } from '../../../conversations/composer/attachments/public.js';
import { useLeaveGuard, type LeaveDecision } from '../../../../components/navigation-guard/public.js';
import { planThreadHandoff } from '../runtime/plan-agent-context.js';
import { threadAsPrompt, type CommentThread } from '../comments/model/plan-comments.js';
import { useOpenCommentsRunToast } from './useOpenCommentsRunToast.js';
import { usePlanAgent } from './usePlanAgent.js';
import { usePlanBrainstorm } from './usePlanBrainstorm.js';
import { usePlanComments } from './usePlanComments.js';
import { useArchivedPlanDetail as usePlanDetail } from '../../screens/useArchivedPlanDetail.js';
import { usePlanDocument } from './usePlanDocument.js';
import { usePlanOutline } from './usePlanOutline.js';
import { usePlanPublish } from './usePlanPublish.js';
import { usePlanReview } from './usePlanReview.js';
import { usePlanRun } from './usePlanRun.js';
import { usePlanStatus } from '../model/plan-status.js';
import { usePlanTerminalAgent } from './usePlanTerminalAgent.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import { planKey } from '../../board/model/plan-keys.js';
import { useCadence } from '../../provider/CadenceContext.js';
import type { PlanEditorPageProps } from '../model/contracts.js';
import { usePlanEditorSaveShortcut } from './usePlanEditorSaveShortcut.js';

export function usePlanEditorController({
  planId,
  onNavigate,
  onBindPlanRepository,
  onStartPlanImplementation,
  terminalAgents: suppliedTerminalAgents,
  onSubmitToTerminalAgent,
}: PlanEditorPageProps) {
  const terminalAgents = suppliedTerminalAgents ?? [];
  const { organizationId, getPlanBinding, refreshPlans } = useCadence();
  const { user } = useUser();
  const binding = getPlanBinding(planId);
  const status = usePlanStatus();
  const editorRef = useRef<CanvasApi | null>(null);
  const previewRef = useRef<PreviewApi | null>(null);
  const planKeyValue = useMemo(() => planKey(planId), [planId]);
  const { detail, setDetail, loadError, reload } = usePlanDetail(planId);
  const document = usePlanDocument({ planId, detail });
  const [documentMode, setDocumentMode] = useState<DocumentMode>('preview');
  const publish = usePlanPublish({
    planId,
    organizationId,
    detail,
    binding,
    document,
    status,
    reload,
    refreshPlans,
  });
  const agent = usePlanAgent({
    organizationId,
    detail,
    setDetail,
    binding,
    document,
    status,
    reload,
    editorRef,
  });
  const comments = usePlanComments({ organizationId, detail, setDetail, binding, status });
  const brainstorm = usePlanBrainstorm({
    detail,
    binding,
    document,
    harnessId: agent.selectedAgent,
    modelId: agent.selectedModel,
  });
  const [mode, setMode] = useState<'comment' | 'brainstorm'>('comment');
  const [repositoryBindingError, setRepositoryBindingError] = useState<string | null>(null);
  const [composerText, setComposerText] = useState('');
  const [composerAttachments, setComposerAttachments] = useState<PromptAttachment[]>([]);
  const [anchor, setAnchor] = useState<{ section: string; text: string } | null>(null);
  const terminal = usePlanTerminalAgent({
    plan: detail?.plan ?? null,
    planKey: planKeyValue,
    onSubmitToTerminalAgent,
  });
  const outline = usePlanOutline(editorRef, previewRef);
  const openCommentCount = comments.threads.filter((thread) => !thread.isResolved).length;
  const reportOpenCommentsBlocked = useOpenCommentsRunToast(planId, openCommentCount);
  const isAgentBusy = agent.busy || brainstorm.isWorking;

  const bindRepository = useCallback(() => {
    if (!detail || binding) return;
    setRepositoryBindingError(null);
    void onBindPlanRepository(detail.plan).catch((error) => {
      setRepositoryBindingError(errorMessage(error, "Open this plan's repository in Exec, then try again."));
    });
  }, [binding, detail, onBindPlanRepository]);
  useEffect(bindRepository, [bindRepository]);

  const changeMode = useCallback((nextMode: 'comment' | 'brainstorm'): void => {
    setMode(nextMode);
    if (nextMode === 'brainstorm') bindRepository();
  }, [bindRepository]);
  const addAttachments = useCallback((paths: string[]) => {
    setComposerAttachments((current) => mergeAttachments(current, paths));
  }, []);
  const removePlanAttachment = useCallback((id: string) => {
    setComposerAttachments((current) => removeAttachment(current, id));
  }, []);
  const requestLeavePlan = useCallback(async (): Promise<LeaveDecision> => {
    const turn = await brainstorm.requestLeave();
    if (turn !== 'allow') return turn;
    return (await document.requestLeave()) ? 'allow' : 'unsaved';
  }, [brainstorm, document]);
  const isPlanOwner = detail?.plan.ownerUserId === user?.id;
  const review = usePlanReview({
    organizationId,
    detail,
    binding,
    userId: user?.id,
    isOwner: !!isPlanOwner,
    reload,
  });
  const run = usePlanRun({
    plan: detail?.plan ?? null,
    isOwner: !!isPlanOwner,
    isPlanBusy: isAgentBusy || status.publish.kind === 'publishing',
    hasOpenComments: openCommentCount > 0,
    harnessId: agent.selectedAgent,
    modelId: agent.selectedModel,
    onConfigureAgent: () => changeMode('brainstorm'),
    onOpenCommentsBlocked: reportOpenCommentsBlocked,
    canPrepareImplementation: publish.canPrepareImplementation,
    onPrepareImplementation: publish.prepareImplementation,
    onBeforeImplementation: async () => (await requestLeavePlan()) === 'allow',
    onStartImplementation: onStartPlanImplementation,
  });
  const isReadOnly = document.phase !== 'ready' || isAgentBusy || run.isSubmitting;
  useLeaveGuard(requestLeavePlan);

  usePlanEditorSaveShortcut(document.flush);

  const submitComposer = useCallback(() => {
    if (run.isSubmitting) return;
    const text = formatAttachmentsForSubmit(composerAttachments, composerText);
    if (!text.trim()) return;
    if (mode === 'comment') {
      void comments.addComment(anchor?.section ?? '', anchor?.text ?? '', text).then((saved) => {
        if (!saved) return;
        setComposerText('');
        setComposerAttachments([]);
        setAnchor(null);
      });
      return;
    }
    if (terminal.agent) {
      void terminal.send(text).then((sent) => {
        if (!sent) return;
        setComposerText('');
        setComposerAttachments([]);
        setAnchor(null);
      });
      return;
    }
    const section = anchor?.section ?? null;
    void brainstorm.run(text, section, () => {
      setComposerText('');
      setComposerAttachments([]);
    }).then((result) => {
      if (result?.proposal) agent.presentProposal(result.proposal.body, result.proposal.baseDigest);
    });
  }, [agent, anchor, brainstorm, comments, composerAttachments, composerText, mode, run.isSubmitting, terminal]);
  const chooseChatAgent = useCallback((harnessId: string): void => {
    terminal.release();
    agent.setSelectedAgent(harnessId);
  }, [agent, terminal]);
  const sendThreadToAgent = useCallback((thread: CommentThread): void => {
    setAnchor({
      section: thread.root.anchorSection,
      text: thread.root.anchorSelection || thread.root.anchorSection,
    });
    const handoff = planThreadHandoff({
      section: thread.root.anchorSection,
      excerpt: thread.root.anchorSelection,
      thread: threadAsPrompt(thread, comments.displayNameOf),
    });
    setComposerText((current) => (current.trim() ? `${current.trimEnd()}\n\n${handoff}` : handoff));
    changeMode('brainstorm');
  }, [changeMode, comments.displayNameOf]);

  const failure = detail ? (document.phase === 'error' ? document.loadError : null) : loadError;
  const canBrainstorm = terminal.agent
    ? terminal.canSend
    : !!binding && !!agent.selectedAgent && !!agent.selectedModel;
  const canComment = !!organizationId && !!detail?.plan.confirmedPlanRevisionId;
  const commentBlocked = detail?.plan.confirmedPlanRevisionId
    ? 'Comments need a workspace connection'
    : 'Confirm this plan before commenting';
  const submitTooltip = mode === 'brainstorm'
    ? (canBrainstorm ? undefined : 'Connect an agent to continue')
    : (canComment ? undefined : commentBlocked);

  return {
    planId,
    onNavigate,
    userId: user?.id,
    organizationId,
    status,
    detail,
    binding,
    document,
    documentMode,
    setDocumentMode,
    publish,
    agent,
    comments,
    brainstorm,
    mode,
    changeMode,
    composerText,
    setComposerText,
    composerAttachments,
    addAttachments,
    removePlanAttachment,
    terminal,
    terminalAgents,
    repositoryBindingError,
    bindRepository,
    anchor,
    setAnchor,
    outline,
    editorRef,
    previewRef,
    planKey: planKeyValue,
    review,
    run,
    isAgentBusy,
    isReadOnly,
    canBrainstorm,
    canComment,
    commentBlocked,
    submitTooltip,
    submitComposer,
    chooseChatAgent,
    sendThreadToAgent,
    failure,
    reload,
  };
}

export type PlanEditorController = ReturnType<typeof usePlanEditorController>;
