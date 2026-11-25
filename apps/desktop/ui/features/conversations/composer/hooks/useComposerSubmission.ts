import type { Dispatch, FormEvent, SetStateAction } from 'react';

import type { HarnessCommand, SessionReadyResult } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import { SEND_FAILURE_FALLBACK, contextPastedText, withContext, type ComposerContextItem } from '../model/context.js';
import {
  MAX_ATTACHMENTS,
  formatAttachmentDisplayForSubmit,
  formatAttachmentsForSubmit,
  formatPathAttachmentsForSubmit,
  pastedTextAttachments,
  type PromptAttachment,
  type PromptPastedTextAttachment,
} from '../attachments/public.js';
import type { PromptTerminalTabOption } from '../model/prompt-destination.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import { resolveEffectiveModel } from '../model/model-effort.js';
import { UNSCOPED_ATTEMPT_TARGET, type SendAttemptTarget } from '../model/target-fence.js';
import { currentModelEffort } from '../runtime/useModelEffort.js';
import type { ComposerSendError } from './useComposerSubmissionState.js';
import type { DocumentPromptTarget } from '../model/document-target.js';
import type { ComposerSwarmChoice, ComposerWorkspaceDraft } from '../model/composer-ports.js';

interface UseComposerSubmissionOptions {
  attachments: readonly PromptAttachment[];
  captureMode: boolean;
  clearDraft: () => void;
  clearDraftIfUnchanged: () => void;
  clearPendingSwitch: () => void;
  commands: readonly HarnessCommand[];
  contextItems: readonly ComposerContextItem[];
  ensureSession: () => Promise<SessionReadyResult | null>;
  harnessId: string | null;
  documentTarget?: DocumentPromptTarget | null;
  modelId?: string | null;
  modelLabel?: string;
  agentLabel?: string;
  hasPendingSwitch: boolean;
  homeWorkMode: 'plan' | 'free-flow' | 'loop';
  isPassThroughMode: boolean;
  isSubmitDisabled: boolean;
  isUnavailable: boolean;
  onCapture?: (
    text: string,
    workMode: 'plan' | 'free-flow' | 'loop',
    pastedText: readonly PromptPastedTextAttachment[],
    displayText: string,
    swarm?: ComposerSwarmChoice,
  ) => void | boolean | Promise<void | boolean>;
  onCaptureBot?: (draft: ComposerWorkspaceDraft) => Promise<boolean>;
  onContextConsumed?: () => void;
  onInvokeCommand: (conversationId: string, commandId: string, commandSlash: string, argumentText: string | null) => Promise<void>;
  onSubmitText: (text: string, pastedText: readonly PromptPastedTextAttachment[], displayText: string, ready: SessionReadyResult, effort: string | null) => Promise<void>;
  /** Saves a Swarm choice made before the chat existed, so the first message already meets it. */
  applySwarm?: (conversationId: string) => Promise<void>;
  swarmEnabled?: boolean;
  acceptSwarm?: (conversationId: string) => void;
  onSubmitToTerminalAgent?: (agent: TerminalPromptAgent, text: string) => Promise<void>;
  onSubmitToTerminalTab?: (terminal: PromptTerminalTabOption, text: string) => Promise<void>;
  selectedEffort: string | null;
  sendError?: ComposerSendError | null;
  setHomeNotice: Dispatch<SetStateAction<'free-flow' | 'terminal-repository-required' | null>>;
  setSendError: Dispatch<SetStateAction<ComposerSendError | null>>;
  setSubmitting: Dispatch<SetStateAction<boolean>>;
  submitting: boolean;
  terminalAgent: TerminalPromptAgent | null;
  terminalDestination: PromptTerminalTabOption | null;
  terminalRequiresRepository: boolean;
  text: string;
  attemptTarget?: SendAttemptTarget;
  isTargetCurrent?: (attempt: SendAttemptTarget) => boolean;
  onBeginAttempt?: (attempt: SendAttemptTarget) => void;
  onEndAttempt?: (attempt: SendAttemptTarget) => void;
}

/** Delivers one composer attempt in the capture, terminal, command, then chat order. */
export function useComposerSubmission({
  attachments: draftAttachments,
  captureMode,
  clearDraft,
  clearDraftIfUnchanged,
  clearPendingSwitch,
  commands,
  contextItems,
  ensureSession,
  harnessId,
  documentTarget,
  modelId,
  modelLabel,
  agentLabel,
  hasPendingSwitch,
  homeWorkMode,
  isPassThroughMode,
  isSubmitDisabled,
  isUnavailable,
  onCapture,
  onCaptureBot,
  onContextConsumed,
  onInvokeCommand,
  onSubmitText,
  applySwarm,
  swarmEnabled,
  acceptSwarm,
  onSubmitToTerminalAgent,
  onSubmitToTerminalTab,
  selectedEffort,
  sendError,
  setHomeNotice,
  setSendError,
  setSubmitting,
  submitting,
  terminalAgent,
  terminalDestination,
  terminalRequiresRepository,
  text,
  attemptTarget,
  isTargetCurrent = () => true,
  onBeginAttempt,
  onEndAttempt,
}: UseComposerSubmissionOptions) {
  const scopedTarget = documentTarget;
  const settleSuccess = (attempt: SendAttemptTarget, consumeContext?: () => void): void => {
    if (!isTargetCurrent(attempt)) return;
    clearDraft();
    consumeContext?.();
  };
  const sendComposer = async (draft: string, transferredAttachments?: readonly PromptAttachment[]): Promise<void> => {
    const omitContext = transferredAttachments !== undefined || (sendError?.omitContext === true && sendError.text === draft);
    const context = omitContext ? [] : contextItems;
    const consumeContext = omitContext ? undefined : onContextConsumed;
    const typed = draft.trim();
    const withCtx = withContext(context, onCaptureBot ? draft : typed);
    // A chip's pasted body travels like a pasted draft attachment, ahead of the person's own.
    const attachments = [...contextPastedText(context), ...(transferredAttachments ?? draftAttachments)];
    const pathAttachmentText = formatPathAttachmentsForSubmit(attachments, withCtx);
    const pastedText = pastedTextAttachments(attachments);
    const displayContext = withContext(context.filter((item) => item.includeInTranscript !== false), typed);
    const displayText = formatAttachmentDisplayForSubmit(attachments, displayContext);
    if ((!pathAttachmentText && pastedText.length === 0) || submitting || isSubmitDisabled || (isUnavailable && !terminalDestination)) return;
    if (attachments.length > MAX_ATTACHMENTS) {
      setSendError({ message: `Attach up to ${MAX_ATTACHMENTS} files. Remove one and try again.`, text: draft });
      return;
    }
    if (!onCaptureBot && !terminalAgent && !harnessId) return;
    if (!onCaptureBot && terminalRequiresRepository) {
      setHomeNotice('terminal-repository-required');
      return;
    }
    const attempt: SendAttemptTarget = { ...(attemptTarget ?? UNSCOPED_ATTEMPT_TARGET) };
    setSendError(null);
    setSubmitting(true);
    onBeginAttempt?.(attempt);
    try {
      if (scopedTarget) {
        if (scopedTarget.busy || !harnessId) return;
        await scopedTarget.onSubmit({
          instruction: formatAttachmentsForSubmit(attachments, withCtx),
          harnessId, modelId: modelId ?? 'default', agentLabel: agentLabel ?? 'The agent',
          effort: selectedEffort,
          ...(modelLabel ? { modelLabel } : {}),
        });
        settleSuccess(attempt, consumeContext);
        return;
      }
      if (hasPendingSwitch) clearPendingSwitch();
      if (onCaptureBot) {
        if (await onCaptureBot({ text: withCtx, attachments })) settleSuccess(attempt, consumeContext);
        return;
      }
      if (captureMode) {
        const accepted = await onCapture?.(
          terminalAgent ? formatAttachmentsForSubmit(attachments, withCtx) : pathAttachmentText,
          homeWorkMode,
          terminalAgent ? [] : pastedText,
          displayText,
          applySwarm ? { enabled: swarmEnabled ?? false, applyToSession: applySwarm, onSessionAccepted: acceptSwarm } : undefined,
        );
        if (accepted === false) return;
        settleSuccess(attempt, consumeContext);
        return;
      }
      if (terminalAgent) {
        if (!onSubmitToTerminalAgent) return;
        await onSubmitToTerminalAgent(terminalAgent, formatAttachmentsForSubmit(attachments, withCtx));
        // Launching can hide the composer before the PTY confirms. Retire only the submitted draft.
        clearDraftIfUnchanged();
        if (isTargetCurrent(attempt)) consumeContext?.();
        return;
      }
      if (terminalDestination) {
        if (!onSubmitToTerminalTab) return;
        await onSubmitToTerminalTab(terminalDestination, formatAttachmentsForSubmit(attachments, withCtx));
        settleSuccess(attempt, consumeContext);
        return;
      }
      if (attachments.length === 0 && typed.startsWith('/') && !isPassThroughMode && commands.length > 0) {
        const [slash, ...argument] = typed.split(/\s+/);
        const command = commands.find((candidate) => candidate.slash === slash);
        if (command?.executable) {
          const ready = await ensureSession();
          if (!ready) return;
          attempt.admittedConversationId = ready.binding.sessionId;
          const currentCommand = ready.commands.find((candidate) => candidate.slash === slash);
          if (currentCommand?.executable) {
            await onInvokeCommand(ready.binding.sessionId, currentCommand.id, currentCommand.slash, argument.join(' ') || null);
            settleSuccess(attempt);
            return;
          }
        }
      }
      const ready = await ensureSession();
      if (!ready) return;
      attempt.admittedConversationId = ready.binding.sessionId;
      const effort = selectedEffort
        ?? currentModelEffort(resolveEffectiveModel(ready.models, modelId ?? ready.binding.modelId));
      await applySwarm?.(ready.binding.sessionId);
      await onSubmitText(pathAttachmentText, pastedText, displayText, ready, effort);
      acceptSwarm?.(ready.binding.sessionId);
      settleSuccess(attempt, consumeContext);
    } catch (reason) {
      const code = typeof reason === 'object' && reason !== null && 'code' in reason && typeof reason.code === 'string'
        ? reason.code
        : null;
      const who = agentLabel ?? 'this coding agent';
      const message = code === 'subscription_required'
        ? `Your ${who} plan doesn't include access right now. Check your ${who} subscription and try again.`
        : code === 'needs_sign_in'
          ? `Sign in to ${who}, then try again.`
          : code === 'model_unavailable'
            ? `The selected ${who} model isn't available on your current plan. Choose another model.`
            : code === 'invalid_effort'
              ? `The selected reasoning effort isn't supported for this ${who} model.`
              : code === 'rate_limited'
                ? `${who} hit a rate limit. Wait a moment and try again.`
                : code === 'harness_capacity_exhausted'
                  ? 'Too many agent sessions are open right now. Close an idle chat and try again.'
                  : code === 'harness_request_timeout'
                    ? `${who} took too long to respond. Try again.`
                    : code === 'not_installed'
                      ? `Install ${who}, then try again.`
                      : errorMessage(reason, SEND_FAILURE_FALLBACK);
      if (isTargetCurrent(attempt)) {
        setSendError({ message, text: draft, target: attempt, ...(omitContext ? { omitContext } : {}) });
      }
    } finally {
      setSubmitting(false);
      onEndAttempt?.(attempt);
    }
  };
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    await sendComposer(text);
  };

  return { sendComposer, submit };
}
