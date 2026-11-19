import { useCallback, type MutableRefObject } from 'react';
import { interruptHarnessSession, steerHarnessSession } from '../../../platform/tauri/harness/sessions.js';
import { COULDNT_STEER, NOTHING_TO_STEER, STILL_STARTING, steerOutput } from '../model/voice-steer.js';

export interface SpokenEntry {
  epoch: number;
  sequence: number;
  request: string;
  delegationId: string;
  state: 'admitting' | 'running' | 'terminal';
  conversationId: string | null;
  cancelled: boolean;
  stoppedByVoice: boolean;
}

/** Commands use their recorded request owner, never the destination currently selected on the call. */
export function useSpokenRequestControls(
  requests: MutableRefObject<SpokenEntry[]>, reportStopped: (delegationId: string) => void,
) {
  const stopRequest = useCallback(async (): Promise<Record<string, unknown>> => {
    const newest = requests.current.at(-1);
    if (!newest || newest.state === 'terminal') return { ok: false, error: 'Nothing asked for on this call is still running.' };
    if (newest.state === 'admitting') {
      newest.cancelled = true;
      requests.current = requests.current.filter(entry => entry !== newest);
      reportStopped(newest.delegationId);
      return { ok: true, stopped: newest.request, stillRunning: requests.current.filter(item => item.state !== 'terminal').length };
    }
    if (newest.conversationId === null) return { ok: false, error: 'Nothing asked for on this call is still running.' };
    newest.stoppedByVoice = true;
    try { await interruptHarnessSession(newest.conversationId); }
    catch { newest.stoppedByVoice = false; return { ok: false, error: "I couldn't stop it. The stop button in the chat can." }; }
    requests.current = requests.current.filter(entry => entry !== newest);
    return { ok: true, stopped: newest.request, stillRunning: requests.current.filter(item => item.state !== 'terminal').length };
  }, [requests, reportStopped]);
  const steerRequest = useCallback(async (idea: string): Promise<Record<string, unknown>> => {
    const newest = requests.current.at(-1);
    if (!newest) return { ok: false, error: NOTHING_TO_STEER };
    if (newest.state === 'terminal') return steerOutput({ delivered: false, reason: 'unsupported' }, newest.request);
    if (newest.state === 'admitting' || newest.conversationId === null) return { ok: false, error: STILL_STARTING };
    try { return steerOutput(await steerHarnessSession(newest.conversationId, idea), newest.request); }
    catch { return { ok: false, error: COULDNT_STEER }; }
  }, [requests]);
  return { stopRequest, steerRequest };
}
