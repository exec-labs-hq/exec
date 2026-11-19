import { useMemo, useRef } from 'react';

import { formatHarnessName, readLastChatAgent, useReadyHarnesses } from '../../agents/public.js';
import type { ReadyAgent, VoiceDestination } from '../model/destination.js';
import type { TerminalVoicePorts } from './terminal-voice-admission.js';
import {
  admitVoiceRequest,
  inOrder,
  type OtherProjectPorts,
  type ProjectPorts,
  type TasksPorts,
  type VoiceAdmission,
} from './voice-admission.js';

interface SessionReady {
  binding: { sessionId: string };
}

interface Options<Ready extends SessionReady> {
  terminal?: TerminalVoicePorts;
  destination: VoiceDestination;
  tasks: TasksPorts<Ready>;
  project: ProjectPorts<Ready> | null;
  other: OtherProjectPorts<Ready> | null;
  /** Account/mount lifetime, independent of navigation and subsequent destination choices. */
  isCurrent?: () => boolean;
}

/**
 * The admission function the transcript delivery calls for each spoken request.
 *
 * It reads the newest destination, ports and ready agents at the moment a request arrives, so a
 * request is admitted under what the person sees now, and a slow earlier request cannot change it.
 */
export function useVoiceAdmission<Ready extends SessionReady>(
  options: Options<Ready>,
): (text: string, note?: string) => Promise<VoiceAdmission> {
  const { items } = useReadyHarnesses();
  const latest = useRef({ options, items });
  latest.current = { options, items };
  return useMemo(() => {
    const queued = inOrder((current: Options<Ready>, last: ReturnType<typeof readLastChatAgent>, text: string, note?: string) => {
      if (current.isCurrent && !current.isCurrent()) return Promise.reject(new Error('This account is no longer active.'));
      // Readiness may change while queued; intent and account ownership must not.
      const ready: ReadyAgent[] = latest.current.items.map((item) => ({
        harnessId: item.harnessId,
        name: item.displayName || formatHarnessName(item.harnessId),
        models: item.models.map((model) => model.id),
      }));
      return admitVoiceRequest({ ...current, ready, last }, text, formatHarnessName, note);
    });
    return (text: string, note?: string) => queued(latest.current.options, readLastChatAgent(), text, note);
  }, []);
}
