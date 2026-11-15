import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { on } from '../../../platform/tauri/events.js';
import type { VoiceTranscriptPayload } from '../../../platform/tauri/event-contract.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { interruptHarnessSession } from '../../../platform/tauri/harness/sessions.js';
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
  composerOwnerTab: WorkspaceTab | null;
  ensureHarnessSession: (request: SessionTargetRequest) => Promise<Ready>;
  /** Lets a lesson written in reply to a spoken request be spoken. Without it every request is plain work. */
  teaching?: TeachingPort;
  /** Brings the Console forward on the conversation a spoken request went to, once its agent has begun a lesson. */
  onLesson?: (conversationId: string) => void | Promise<unknown>;
  /** Opens the conversation a spoken request went to in the Console. */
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
   * asks, and this is the one place that knows. With no request yet it does nothing and says so, and
   * the Console simply comes to the front.
   */
  openRequest: () => boolean;
  /** Stop the newest spoken request on this call that is still running, as the chat's stop button does. */
  stopRequest: () => Promise<Record<string, unknown>>;
}

const NOTHING_RUNNING = 'Nothing asked for on this call is still running.';
const COULDNT_STOP = "I couldn't stop it. The stop button in the chat can.";

/**
 * Delivers each finalized Voice transcript once to its visible chat target. A transcript that carries a
 * delegation id came from the spoken conversation: its turn is followed and reported back.
 */
export function useVoiceTranscriptDelivery<Ready>({
  callLive,
  admit,
  composerOwnerTab,
  ensureHarnessSession,
  teaching,
  onLesson,
  onOpenConversation,
  setComposerSendFailure,
  submitHarnessText,
}: UseVoiceTranscriptDeliveryOptions<Ready>): VoiceTranscriptDelivery {
  const deliveredVoiceTranscriptIds = useRef(new Set<string>());
  const onOpenConversationRef = useRef(onOpenConversation);
  onOpenConversationRef.current = onOpenConversation;
  // Set when a request has a home, not when it finishes, so a slow old answer never moves the target.
  const requestConversation = useRef<string | null>(null);
  // Spoken requests still running, newest last. Only this call's, so a stop never reaches typed work.
  const running = useRef<Array<{ conversationId: string; request: string }>>([]);
  useEffect(() => {
    if (!callLive) {
      requestConversation.current = null;
      running.current = [];
    }
  }, [callLive]);
  const stopRequest = useCallback(async (): Promise<Record<string, unknown>> => {
    const newest = running.current.at(-1);
    if (!newest) return { ok: false, error: NOTHING_RUNNING };
    try {
      await interruptHarnessSession(newest.conversationId);
    } catch {
      return { ok: false, error: COULDNT_STOP };
    }
    running.current = running.current.filter((entry) => entry !== newest);
    return { ok: true, stopped: newest.request, stillRunning: running.current.length };
  }, []);
  const openRequest = useCallback((): boolean => {
    const conversationId = requestConversation.current;
    if (conversationId === null) return false;
    void Promise.resolve(onOpenConversationRef.current?.(conversationId)).catch(() => undefined);
    return true;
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
      let entry: { conversationId: string; request: string } | null = null;
      void runAdmittedTurn({
        admit: async () => {
          const admission = await admit(text);
          requestConversation.current = admission.sessionId;
          if (admission.sessionId !== null) {
            entry = { conversationId: admission.sessionId, request: text };
            running.current.push(entry);
          }
          return admission;
        },
        report: reportToVoice(delegationId),
        ...(teaching ? { teaching } : {}),
        ...(onLesson ? { onLesson } : {}),
      }).finally(() => {
        running.current = running.current.filter((item) => item !== entry);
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

  return { openRequest, stopRequest };
}
