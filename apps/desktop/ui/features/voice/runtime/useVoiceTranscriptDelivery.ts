import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { on } from '../../../platform/tauri/events.js';
import type { VoiceTranscriptPayload } from '../../../platform/tauri/event-contract.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import {
  SEND_FAILURE_FALLBACK,
  type ComposerSendFailure,
} from '../../conversations/composer/context/public.js';
import type { SessionTargetRequest } from '../../conversations/session-target-public.js';

interface UseVoiceTranscriptDeliveryOptions<Ready> {
  composerOwnerTab: WorkspaceTab | null;
  ensureHarnessSession: (request: SessionTargetRequest) => Promise<Ready>;
  setComposerSendFailure: Dispatch<SetStateAction<ComposerSendFailure | null>>;
  submitHarnessText: (
    text: string,
    pastedText: readonly { text: string }[],
    displayText: string,
    ready: Ready,
  ) => Promise<void>;
}

/** Delivers each finalized Voice transcript once to its visible chat target. */
export function useVoiceTranscriptDelivery<Ready>({
  composerOwnerTab,
  ensureHarnessSession,
  setComposerSendFailure,
  submitHarnessText,
}: UseVoiceTranscriptDeliveryOptions<Ready>): void {
  const deliveredVoiceTranscriptIds = useRef(new Set<string>());
  const submitVoiceHarnessText = useCallback(async (
    request: SessionTargetRequest,
    text: string,
  ): Promise<void> => {
    const ready = await ensureHarnessSession(request);
    await submitHarnessText(text, [], text, ready);
  }, [ensureHarnessSession, submitHarnessText]);
  const transcriptHandlerRef = useRef<(payload: VoiceTranscriptPayload) => void>(() => {});

  transcriptHandlerRef.current = ({ messageId, text }) => {
    if (!text.trim()) return;
    if (composerOwnerTab?.kind !== 'chat') return;
    if (!composerOwnerTab.harnessId) return;

    const delivered = deliveredVoiceTranscriptIds.current;
    if (delivered.has(messageId)) return;
    delivered.add(messageId);
    if (delivered.size > 256) {
      const oldest = delivered.values().next().value;
      if (oldest) delivered.delete(oldest);
    }

    void submitVoiceHarnessText(
      {
        conversationId: composerOwnerTab.sessionId,
        harnessId: composerOwnerTab.harnessId,
        modelId: composerOwnerTab.selectedModelId,
      },
      text,
    ).catch((reason) => {
      setComposerSendFailure((current) => ({
        id: (current?.id ?? 0) + 1,
        message: errorMessage(reason, SEND_FAILURE_FALLBACK),
        text,
      }));
    });
  };

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void on('voice:transcript', (payload) => transcriptHandlerRef.current(payload)).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
