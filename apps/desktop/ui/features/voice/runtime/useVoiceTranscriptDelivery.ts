import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { on } from '../../../platform/tauri/events.js';
import type { VoiceTranscriptPayload } from '../../../platform/tauri/event-contract.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { interruptHarnessSession, steerHarnessSession } from '../../../platform/tauri/harness/sessions.js';
import { voiceDelegationUpdate, type DelegationUpdateKind } from '../../../platform/tauri/voice.js';
import {
  SEND_FAILURE_FALLBACK,
  type ComposerSendFailure,
} from '../../conversations/composer/context/public.js';
import type { SessionTargetRequest } from '../../conversations/session-target-public.js';
import { drawingNote } from '../model/brief.js';
import { COULDNT_STEER, NOTHING_TO_STEER, STILL_STARTING, steerOutput } from '../model/voice-steer.js';
import type { TeachingPort } from './teaching-hold.js';
import { runAdmittedTurn, type VoiceAdmission } from './voice-admission.js';

interface UseVoiceTranscriptDeliveryOptions<Ready> {
  /** Whether a call is live. The conversation a request went to is forgotten when it is not. */
  callLive: boolean;
  /** Prepares the conversation for a spoken request: Tasks or the open project. */
  admit: (text: string, note?: string) => Promise<VoiceAdmission>;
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
  /** Add the person's idea to the newest spoken request on this call that is still running, without interrupting it. */
  steerRequest: (idea: string) => Promise<Record<string, unknown>>;
}

type SpokenEntry = {
  epoch: number;
  request: string;
  delegationId: string;
  state: 'admitting' | 'running' | 'terminal';
  conversationId: string | null;
  cancelled: boolean;
  stoppedByVoice: boolean;
};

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
  const callLiveRef = useRef(callLive);
  callLiveRef.current = callLive;
  const callEpoch = useRef(0);
  // Set when a request has a home, not when it finishes, so a slow old answer never moves the target.
  const requestConversation = useRef<string | null>(null);
  // Spoken requests on this call, newest last. Typed work never enters this list.
  const requests = useRef<SpokenEntry[]>([]);

  useEffect(() => {
    if (!callLive) {
      callEpoch.current += 1;
      requestConversation.current = null;
      requests.current = [];
    }
  }, [callLive]);

  const stopRequest = useCallback(async (): Promise<Record<string, unknown>> => {
    const newest = requests.current.at(-1);
    if (!newest || newest.state === 'terminal') return { ok: false, error: NOTHING_RUNNING };
    if (newest.state === 'admitting') {
      newest.cancelled = true;
      requests.current = requests.current.filter((entry) => entry !== newest);
      reportToVoice(newest.delegationId)('done', '');
      return {
        ok: true,
        stopped: newest.request,
        stillRunning: requests.current.filter((item) => item.state !== 'terminal').length,
      };
    }
    if (newest.conversationId === null) return { ok: false, error: NOTHING_RUNNING };
    newest.stoppedByVoice = true;
    try {
      await interruptHarnessSession(newest.conversationId);
    } catch {
      newest.stoppedByVoice = false;
      return { ok: false, error: COULDNT_STOP };
    }
    requests.current = requests.current.filter((entry) => entry !== newest);
    return {
      ok: true,
      stopped: newest.request,
      stillRunning: requests.current.filter((item) => item.state !== 'terminal').length,
    };
  }, []);

  const steerRequest = useCallback(async (idea: string): Promise<Record<string, unknown>> => {
    const newest = requests.current.at(-1);
    if (!newest) return { ok: false, error: NOTHING_TO_STEER };
    if (newest.state === 'terminal') {
      return steerOutput({ delivered: false, reason: 'unsupported' }, newest.request);
    }
    if (newest.state === 'admitting' || newest.conversationId === null) {
      return { ok: false, error: STILL_STARTING };
    }
    try {
      return steerOutput(await steerHarnessSession(newest.conversationId, idea), newest.request);
    } catch {
      return { ok: false, error: COULDNT_STEER };
    }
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

  transcriptHandlerRef.current = ({ messageId, text, delegationId, drawing }) => {
    if (!text.trim()) return;

    if (delegationId) {
      // A spoken request is not tied to the chat on screen: its destination decides where it goes.
      if (!markDelivered(messageId)) return;
      const entry: SpokenEntry = {
        epoch: callEpoch.current,
        request: text,
        delegationId,
        state: 'admitting',
        conversationId: null,
        cancelled: false,
        stoppedByVoice: false,
      };
      if (callLiveRef.current) requests.current.push(entry);
      const isCurrentCall = (): boolean => callLiveRef.current && callEpoch.current === entry.epoch;
      const retire = (): void => {
        requests.current = requests.current.filter((item) => item !== entry);
      };
      const sendReport = reportToVoice(delegationId);
      void runAdmittedTurn({
        admit: async () => {
          const admission = await admit(text, drawingNote(drawing));
          if (entry.cancelled) throw new Error('cancelled');
          if (isCurrentCall()) requestConversation.current = admission.sessionId;
          if (admission.kind === 'terminal') {
            return {
              ...admission,
              submit: async () => {
                if (entry.cancelled) throw new Error('cancelled');
                await admission.submit();
                if (!entry.cancelled && isCurrentCall()) {
                  entry.state = 'terminal';
                  requests.current = requests.current.filter((item) => item === entry || item.state !== 'terminal');
                } else {
                  retire();
                }
              },
            };
          }
          return {
            ...admission,
            submit: async () => {
              if (entry.cancelled) throw new Error('cancelled');
              await admission.submit();
              if (entry.cancelled) {
                void interruptHarnessSession(admission.sessionId).catch(() => undefined);
                throw new Error('cancelled');
              }
              if (isCurrentCall()) {
                entry.conversationId = admission.sessionId;
                entry.state = 'running';
                requests.current = requests.current.filter((item) => item === entry || item.state !== 'terminal');
              } else {
                retire();
              }
            },
          };
        },
        onTurnEnd: retire,
        stoppedByVoice: () => entry.stoppedByVoice,
        report: (kind, message) => {
          if (!entry.cancelled) sendReport(kind, message);
        },
        ...(teaching ? { teaching } : {}),
        ...(onLesson ? { onLesson } : {}),
      }).finally(() => {
        if (entry.state !== 'terminal') retire();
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

  return { openRequest, stopRequest, steerRequest };
}
