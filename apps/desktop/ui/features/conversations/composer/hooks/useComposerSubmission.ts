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
import type { ComposerSendError } from './useComposerSubmissionState.js';
import type { DocumentPromptTarget } from '../model/document-target.js';
import type { ComposerSwarmChoice } from '../model/composer-ports.js';

interface UseComposerSubmissionOptions {
  attachments: readonly PromptAttachment[];
  captureMode: boolean;
  clearDraft: () => void;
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
  setHomeNotice: Dispatch<SetStateAction<'free-flow' | 'terminal-repository-required' | null>>;
  setSendError: Dispatch<SetStateAction<ComposerSendError | null>>;
  setSubmitting: Dispatch<SetStateAction<boolean>>;
  submitting: boolean;
  terminalAgent: TerminalPromptAgent | null;
  terminalDestination: PromptTerminalTabOption | null;
  terminalRequiresRepository: boolean;
  text: string;
}

/** Delivers one composer attempt in the capture, terminal, command, then chat order. */
export function useComposerSubmission({
  attachments: draftAttachments,
  captureMode,
  clearDraft,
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
  onContextConsumed,
  onInvokeCommand,
  onSubmitText,
  applySwarm,
  swarmEnabled,
  acceptSwarm,
  onSubmitToTerminalAgent,
  onSubmitToTerminalTab,
  selectedEffort,
  setHomeNotice,
  setSendError,
  setSubmitting,
  submitting,
  terminalAgent,
  terminalDestination,
  terminalRequiresRepository,
  text,
}: UseComposerSubmissionOptions) {
  const scopedTarget = documentTarget;
  const sendComposer = async (draft: string): Promise<void> => {
    const typed = draft.trim();
    const withCtx = withContext(contextItems, typed);
    // A chip's pasted body travels like a pasted draft attachment, ahead of the person's own.
    const attachments = [...contextPastedText(contextItems), ...draftAttachments];
    const pathAttachmentText = formatPathAttachmentsForSubmit(attachments, withCtx);
    const pastedText = pastedTextAttachments(attachments);
    const displayText = formatAttachmentDisplayForSubmit(attachments, withCtx);
    if ((!pathAttachmentText && pastedText.length === 0) || submitting || isSubmitDisabled || (isUnavailable && !terminalDestination)) return;
    if (attachments.length > MAX_ATTACHMENTS) {
      setSendError({ message: `Attach up to ${MAX_ATTACHMENTS} files. Remove one and try again.`, text: draft });
      return;
    }
    if (!terminalAgent && !harnessId) return;
    if (terminalRequiresRepository) {
      setHomeNotice('terminal-repository-required');
      return;
    }
    setSendError(null);
    setSubmitting(true);
    try {
      if (scopedTarget) {
        if (scopedTarget.busy || !harnessId) return;
        await scopedTarget.onSubmit({
          instruction: formatAttachmentsForSubmit(attachments, withCtx),
          harnessId, modelId: modelId ?? 'default', agentLabel: agentLabel ?? 'The agent',
          effort: selectedEffort,
          ...(modelLabel ? { modelLabel } : {}),
        });
        clearDraft();
        onContextConsumed?.();
        return;
      }
      if (hasPendingSwitch) clearPendingSwitch();
      if (captureMode) {
        const accepted = await onCapture?.(
          terminalAgent ? formatAttachmentsForSubmit(attachments, withCtx) : pathAttachmentText,
          homeWorkMode,
          terminalAgent ? [] : pastedText,
          displayText,
          applySwarm ? { enabled: swarmEnabled ?? false, applyToSession: applySwarm, onSessionAccepted: acceptSwarm } : undefined,
        );
        if (accepted === false) return;
        clearDraft();
        onContextConsumed?.();
        return;
      }
      if (terminalAgent) {
        if (!onSubmitToTerminalAgent) return;
        await onSubmitToTerminalAgent(terminalAgent, formatAttachmentsForSubmit(attachments, withCtx));
        clearDraft();
        onContextConsumed?.();
        return;
      }
      if (terminalDestination) {
        if (!onSubmitToTerminalTab) return;
        await onSubmitToTerminalTab(terminalDestination, formatAttachmentsForSubmit(attachments, withCtx));
        clearDraft();
        onContextConsumed?.();
        return;
      }
      if (attachments.length === 0 && typed.startsWith('/') && !isPassThroughMode && commands.length > 0) {
        const [slash, ...argument] = typed.split(/\s+/);
        const command = commands.find((candidate) => candidate.slash === slash);
        if (command?.executable) {
          const ready = await ensureSession();
          if (!ready) return;
          const currentCommand = ready.commands.find((candidate) => candidate.slash === slash);
          if (currentCommand?.executable) {
            await onInvokeCommand(ready.binding.sessionId, currentCommand.id, currentCommand.slash, argument.join(' ') || null);
            clearDraft();
            return;
          }
        }
      }
      const ready = await ensureSession();
      if (!ready) return;
      await applySwarm?.(ready.binding.sessionId);
      await onSubmitText(pathAttachmentText, pastedText, displayText, ready, selectedEffort);
      acceptSwarm?.(ready.binding.sessionId);
      clearDraft();
      onContextConsumed?.();
    } catch (reason) {
      setSendError({ message: errorMessage(reason, SEND_FAILURE_FALLBACK), text: draft });
    } finally {
      setSubmitting(false);
    }
  };
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    await sendComposer(text);
  };

  return { sendComposer, submit };
}
