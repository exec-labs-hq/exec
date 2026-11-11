import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { on } from '../../../platform/tauri/events.js';
import type { VoiceTranscriptPayload } from '../../../platform/tauri/event-contract.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { onTeachAsk, onTeachOpen, teachCompleteHandoff } from '../../../platform/tauri/teach.js';
import { voiceDelegationUpdate, type DelegationUpdateKind } from '../../../platform/tauri/voice.js';
import {
  SEND_FAILURE_FALLBACK,
  type ComposerSendFailure,
} from '../../conversations/composer/context/public.js';
import type { SessionTargetRequest } from '../../conversations/session-target-public.js';
import type { VoiceAdmission } from './voice-admission.js';
import type { TeachingPort } from './teaching-hold.js';
import { runAdmittedTurn } from './voice-admission.js';

interface UseVoiceTranscriptDeliveryOptions<Ready> {
  /** Whether a call is live. The conversation a request went to is forgotten when it is not. */
  callLive: boolean;
  /** Prepares the conversation for a spoken request: Tasks or the open project. */
  admit: (text: string) => Promise<VoiceAdmission>;
  admitToConversation?: (text: string, conversationId: string) => Promise<VoiceAdmission>;
  composerOwnerTab: WorkspaceTab | null;
  ensureHarnessSession: (request: SessionTargetRequest) => Promise<Ready>;
  /** Lets a spoken request be taught on screen. Without it every request is plain work. */
  teaching?: TeachingPort;
  /** Opens the active spoken conversation in the Console when requested from the Stage. */
  onOpenConversation?: (conversationId: string | null) => Promise<boolean> | boolean | void;
  setComposerSendFailure: Dispatch<SetStateAction<ComposerSendFailure | null>>;
  submitHarnessText: (
    text: string,
    pastedText: readonly { text: string }[],
    displayText: string,
    ready: Ready,
  ) => Promise<void>;
}

/** Tell the voice what became of a request. A voice that has gone away is not an error. */
const reportToVoice = (delegationId: string) => (kind: DelegationUpdateKind, text: string): void => {
  void voiceDelegationUpdate(delegationId, kind, text).catch(() => undefined);
};

export interface VoiceTranscriptDelivery {
  /**
   * Show the conversation the latest spoken request went to. The pill never says which: it only
   * asks, and this is the one place that knows. With no request yet it does nothing, and the
   * Console simply comes to the front.
   */
  openRequest: () => void;
}

/**
 * Delivers each finalized Voice transcript once to its visible chat target. A transcript that carries a
 * delegation id came from the spoken conversation: its turn is followed and reported back.
 */
export function useVoiceTranscriptDelivery<Ready>({
  callLive,
  admit,
  admitToConversation,
  composerOwnerTab,
  ensureHarnessSession,
  teaching,
  onOpenConversation,
  setComposerSendFailure,
  submitHarnessText,
}: UseVoiceTranscriptDeliveryOptions<Ready>): VoiceTranscriptDelivery {
  const deliveredVoiceTranscriptIds = useRef(new Set<string>());
  const onOpenConversationRef = useRef(onOpenConversation);
  onOpenConversationRef.current = onOpenConversation;
  // Set when a request has a home, not when it finishes, so a slow old answer never moves the target.
  const requestConversation = useRef<string | null>(null);
  useEffect(() => {
    if (!callLive) requestConversation.current = null;
  }, [callLive]);
  const openRequest = useCallback((): void => {
    const conversationId = requestConversation.current;
    if (conversationId === null) return;
    void Promise.resolve(onOpenConversationRef.current?.(conversationId)).catch(() => undefined);
  }, []);
  const submitVoiceHarnessText = useCallback(async (
    request: SessionTargetRequest,
    text: string,
  ): Promise<void> => {
    const ready = await ensureHarnessSession(request);
    await submitHarnessText(text, [], text, ready);
  }, [ensureHarnessSession, submitHarnessText]);
  const transcriptHandlerRef = useRef<(payload: VoiceTranscriptPayload) => void>(() => {});

  const markDelivered = (messageId: string): boolean => {
    const delivered = deliveredVoiceTranscriptIds.current;
    if (delivered.has(messageId)) return false;
    delivered.add(messageId);
    if (delivered.size > 256) {
      const oldest = delivered.values().next().value;
      if (oldest) delivered.delete(oldest);
    }
    return true;
  };

  transcriptHandlerRef.current = ({ messageId, text, delegationId }) => {
    if (!text.trim()) return;

    if (delegationId) {
      // A spoken request is not tied to the chat on screen: its destination decides where it goes.
      if (!markDelivered(messageId)) return;
      void runAdmittedTurn({
        admit: async () => {
          const admission = await admit(text);
          requestConversation.current = admission.sessionId;
          return admission;
        },
        report: reportToVoice(delegationId),
        ...(teaching ? { teaching } : {}),
      });
      return;
    }

    // Plain dictation types into the visible chat, exactly as before.
    if (composerOwnerTab?.kind !== 'chat' || !composerOwnerTab.harnessId) return;
    if (!markDelivered(messageId)) return;
    const request = {
      conversationId: composerOwnerTab.sessionId,
      harnessId: composerOwnerTab.harnessId,
      modelId: composerOwnerTab.selectedModelId,
    };
    void submitVoiceHarnessText(request, text).catch((reason) => {
      setComposerSendFailure((current) => ({
        id: (current?.id ?? 0) + 1,
        message: errorMessage(reason, SEND_FAILURE_FALLBACK),
        text,
      }));
    });
  };

  // A question picked on the lesson's Stage goes where spoken work goes, as an ordinary request: it
  // shows in the chat, and nothing is spoken about it unless the person is on a call. A click is
  // not speech, so a request that cannot start is shown like any message that was not sent.
  const admitRef = useRef(admit);
  admitRef.current = admit;
  const admitOwnedRef = useRef(admitToConversation);
  admitOwnedRef.current = admitToConversation;
  const teachingRef = useRef(teaching);
  teachingRef.current = teaching;
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void onTeachAsk(({ text, conversationId }) => {
      void runAdmittedTurn({
        admit: async () => {
          const admission = conversationId
            ? await (admitOwnedRef.current?.(text, conversationId) ?? Promise.reject(new Error("This conversation is unavailable.")))
            : await admitRef.current(text);
          return admission;
        },
        report: (kind, message) => {
          if (kind === 'failed') setComposerSendFailure((current) => ({ id: (current?.id ?? 0) + 1, message, text }));
        },
        ...(teachingRef.current ? { teaching: teachingRef.current } : {}),
      });
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void onTeachOpen(({ conversationId, handoffId }) => {
      const opened = onOpenConversationRef.current?.(conversationId ?? null);
      void Promise.resolve(opened).then((ok) => {
        if (!disposed && ok === true && handoffId !== undefined) return teachCompleteHandoff(handoffId);
        return undefined;
      }).catch(() => undefined);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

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

  return { openRequest };
}
