import { useEffect, useRef, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction } from 'react';

import { useSwarmAvailability } from '../../../orchestration/public.js';
import type { PromptAttachment } from '../attachments/public.js';
import type { ComposerSwarmPort } from '../model/composer-ports.js';
import type { HarnessComposerProps, HomeWorkMode } from '../model/contracts.js';
import { buildAttemptTarget, matchesAttemptTarget, type SendAttemptTarget } from '../model/target-fence.js';
import { useComposerDraftRequest } from './useComposerDraftRequest.js';
import { useComposerExternalRequests } from './useComposerExternalRequests.js';
import { useComposerMentions } from './useComposerMentions.js';
import type { ComposerSendError } from './useComposerSubmissionState.js';

/** Tracks mounted lifetime and matches send attempts against the active tab/chat target. */
export function useComposerAttemptFence({
  layout, props, terminalTabId, rawSubmitting, submittingTarget, sendError,
}: {
  layout: 'home' | 'docked'; props: HarnessComposerProps; terminalTabId: string | null;
  rawSubmitting: boolean; submittingTarget: SendAttemptTarget | null; sendError: ComposerSendError | null;
}) {
  const currentTarget = buildAttemptTarget({
    layout,
    fenceKey: props.fenceKey,
    documentTabId: props.documentTarget?.tabId ?? null,
    terminalTabId,
    canvasTabId: props.canvasContextTabId ?? null,
    draftContextId: props.draftContextId ?? null,
    conversationId: props.activeConversationId,
  });
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const currentTargetRef = useRef<SendAttemptTarget>(currentTarget);
  currentTargetRef.current = currentTarget;
  const isTargetCurrent = (attempt: SendAttemptTarget): boolean =>
    aliveRef.current && matchesAttemptTarget(currentTargetRef.current, attempt);
  const submitting = rawSubmitting && (submittingTarget === null || matchesAttemptTarget(currentTarget, submittingTarget));
  const visibleSendError = sendError && (!sendError.target || matchesAttemptTarget(currentTarget, sendError.target))
    ? sendError
    : null;

  return { currentTarget, currentTargetRef, isTargetCurrent, submitting, visibleSendError };
}

/** Resolves Swarm eligibility and availability port for the current composer target. */
export function useComposerSwarmPort({
  scopedTarget, swarmProp, aimedTerminalAgent, captureMode, homeWorkMode, harness,
}: {
  scopedTarget: boolean; swarmProp: ComposerSwarmPort | undefined; aimedTerminalAgent: boolean;
  captureMode: boolean; homeWorkMode: HomeWorkMode; harness: { supportsLoops?: boolean } | null;
}): ComposerSwarmPort | undefined {
  const agentReason = aimedTerminalAgent ? 'Swarm is unavailable for Terminal agents.'
    : captureMode && homeWorkMode !== 'free-flow' ? 'Swarm is available in Free flow.'
      : !harness ? 'Choose an agent to use Swarm.'
        : !harness.supportsLoops ? 'This agent cannot use Exec tools.' : null;
  const availability = useSwarmAvailability(!scopedTarget && !!swarmProp, agentReason);
  if (scopedTarget || !swarmProp) return undefined;
  return {
    ...swarmProp,
    disabledReason: swarmProp.disabledReason ?? availability.disabledReason,
    refreshAvailability: () => { swarmProp.refreshAvailability?.(); availability.refreshAvailability(); },
  };
}

/** Wires draft prefill, external submit/failure requests, @-mentions, and textarea key bindings. */
export function useComposerAuxiliaryWiring({
  props, currentTarget, captureMode, disabled, hasDraft, text, setText, setAttachments,
  sendError, setSendError, sendComposer, inputRef, mentionsEnabled, showCommandPalette, handleCommandKeyDown,
}: {
  props: HarnessComposerProps; currentTarget: SendAttemptTarget; captureMode: boolean; disabled: boolean; hasDraft: boolean;
  text: string; setText: Dispatch<SetStateAction<string>>; setAttachments: Dispatch<SetStateAction<PromptAttachment[]>>;
  sendError: ComposerSendError | null; setSendError: Dispatch<SetStateAction<ComposerSendError | null>>;
  sendComposer: (draft: string, transferredAttachments?: readonly PromptAttachment[]) => Promise<void>;
  inputRef: RefObject<HTMLTextAreaElement | null>; mentionsEnabled: boolean; showCommandPalette: boolean;
  handleCommandKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
}) {
  useComposerDraftRequest({
    request: props.draftRequest, onHandled: props.onDraftRequestHandled,
    onSubmit: disabled || props.isWorking || captureMode ? undefined : (draft) => { void sendComposer(draft.text, draft.attachments ?? []); },
    scopedTabId: props.documentTarget?.tabId ?? props.canvasContextTabId ?? props.draftContextId ?? null, text, setText, setAttachments,
  });
  useComposerExternalRequests({
    activeConversationId: props.activeConversationId, currentTarget, sendError, captureMode, disabled, hasDraft,
    inputRef, isWorking: props.isWorking, onSendFailureHandled: props.onSendFailureHandled,
    onSubmitRequestHandled: props.onSubmitRequestHandled, sendComposer, sendFailure: props.sendFailure ?? null,
    setSendError, setText, submitRequest: props.submitRequest ?? null,
  });
  const mentions = useComposerMentions({ source: props.mentionSource, enabled: mentionsEnabled, text, setText, inputRef });
  const handleInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (handleCommandKeyDown(event) || mentions.handleKeyDown(event)) return;
    if (event.key === 'Escape' && showCommandPalette) { event.preventDefault(); setText(''); return; }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };
  return { mentionPalette: mentions.palette, handleInputKeyDown };
}
