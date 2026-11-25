import { useCallback, useEffect, useRef, useState } from 'react';
import { showErrorToast } from '../../../components/toast.js';
import type { AgentChoice } from '../model/destination.js';
import { sanitizeVoiceError } from '../model/voice-error-copy.js';

const ENGINE_ERROR_CLEAR_MS = 6_000;

/** Keep native configuration errors visible briefly and ignore completions for a retired call target. */
export function useVoiceEngineChange(owner: string, change: (agent: AgentChoice) => void | Promise<void>) {
  const scope = useRef({ owner, live: true, pending: false });
  if (scope.current.owner !== owner) {
    scope.current.live = false;
    scope.current = { owner, live: true, pending: false };
  }
  const captured = scope.current;
  const [state, setState] = useState({ owner, pending: false, error: null as string | null });
  useEffect(() => { captured.live = true; return () => { captured.live = false; }; }, [captured]);
  useEffect(() => {
    if (state.owner !== owner || !state.error) return undefined;
    const timer = setTimeout(() => {
      setState((cur) => (cur.owner === owner && !cur.pending ? { owner, pending: false, error: null } : cur));
    }, ENGINE_ERROR_CLEAR_MS);
    return () => clearTimeout(timer);
  }, [owner, state.owner, state.error]);
  const choose = useCallback((agent: AgentChoice): void => {
    if (!captured.live || captured.pending) return;
    captured.pending = true;
    setState({ owner, pending: true, error: null });
    void Promise.resolve().then(() => { if (captured.live) return change(agent); }).then(() => {
      if (captured.live) setState({ owner, pending: false, error: null });
    }, () => {
      if (!captured.live) return;
      const error = sanitizeVoiceError("Couldn't change the agent. Try again.");
      setState({ owner, pending: false, error });
      showErrorToast(error, 'voice:engine-change');
    }).finally(() => { captured.pending = false; });
  }, [captured, owner, change]);
  return { choose, pending: state.owner === owner && state.pending, error: state.owner === owner ? state.error : null };
}
