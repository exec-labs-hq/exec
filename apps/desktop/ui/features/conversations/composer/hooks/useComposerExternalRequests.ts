import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';

import {
  SEND_FAILURE_FALLBACK,
  type ComposerSendFailure,
  type ComposerSubmitRequest,
} from '../model/context.js';
import { matchesAttemptTarget, type SendAttemptTarget } from '../model/target-fence.js';
import type { ComposerSendError } from './useComposerSubmissionState.js';

interface UseComposerExternalRequestsOptions {
  activeConversationId: string | null;
  currentTarget?: SendAttemptTarget;
  sendError?: ComposerSendError | null;
  captureMode: boolean;
  disabled: boolean;
  /** Typed text or attachments are waiting in the draft. */
  hasDraft: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  isWorking: boolean;
  onSendFailureHandled?: (id: number) => void;
  onSubmitRequestHandled?: (id: number) => void;
  sendComposer: (draft: string) => Promise<void>;
  sendFailure: ComposerSendFailure | null;
  setSendError: Dispatch<SetStateAction<ComposerSendError | null>>;
  setText: Dispatch<SetStateAction<string>>;
  submitRequest: ComposerSubmitRequest | null;
}

/** Handles external one-shot sends, failure retries, and conversation error resets. */
export function useComposerExternalRequests({
  activeConversationId,
  currentTarget,
  sendError,
  captureMode,
  disabled,
  hasDraft,
  inputRef,
  isWorking,
  onSendFailureHandled,
  onSubmitRequestHandled,
  sendComposer,
  sendFailure,
  setSendError,
  setText,
  submitRequest,
}: UseComposerExternalRequestsOptions): void {
  const handledSubmitRequestRef = useRef(0);
  useEffect(() => {
    if (!submitRequest || submitRequest.id === handledSubmitRequestRef.current) return;
    handledSubmitRequestRef.current = submitRequest.id;
    onSubmitRequestHandled?.(submitRequest.id);
    const canSend = !disabled && !isWorking && !captureMode && !(submitRequest.keepDraft && hasDraft);
    if (!canSend) {
      setText((current) => current.trim() ? current : submitRequest.text);
      inputRef.current?.focus();
      return;
    }
    void sendComposer(submitRequest.text);
    // The request is the trigger; everything else is read when it fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitRequest]);

  const handledSendFailureRef = useRef(0);
  useEffect(() => {
    if (!sendFailure || sendFailure.id === handledSendFailureRef.current) return;
    handledSendFailureRef.current = sendFailure.id;
    onSendFailureHandled?.(sendFailure.id);
    setSendError({
      message: sendFailure.message || SEND_FAILURE_FALLBACK,
      text: sendFailure.text,
      ...(currentTarget ? { target: { ...currentTarget } } : {}),
    });
    // The failure is the trigger; everything else is read when it fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendFailure]);

  useEffect(() => {
    setSendError(null);
  }, [activeConversationId, setSendError]);

  useEffect(() => {
    if (currentTarget && sendError?.target && !matchesAttemptTarget(currentTarget, sendError.target)) {
      setSendError(null);
    }
  }, [currentTarget, sendError, setSendError]);
}
