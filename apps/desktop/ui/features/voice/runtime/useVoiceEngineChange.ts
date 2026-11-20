import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../../platform/tauri/operations.js';
import type { AgentChoice } from '../model/destination.js';

/** Keep native configuration errors visible and ignore completions for a retired call target. */
export function useVoiceEngineChange(owner: string, change: (agent: AgentChoice) => void | Promise<void>) {
  const scope = useRef({ owner, live: true, pending: false });
  if (scope.current.owner !== owner) {
    scope.current.live = false;
    scope.current = { owner, live: true, pending: false };
  }
  const captured = scope.current;
  const [state, setState] = useState({ owner, pending: false, error: null as string | null });
  useEffect(() => { captured.live = true; return () => { captured.live = false; }; }, [captured]);
  const choose = useCallback((agent: AgentChoice): void => {
    if (!captured.live || captured.pending) return;
    captured.pending = true;
    setState({ owner, pending: true, error: null });
    void Promise.resolve().then(() => { if (captured.live) return change(agent); }).then(() => {
      if (captured.live) setState({ owner, pending: false, error: null });
    }, reason => {
      if (!captured.live) return;
      const error = [...errorMessage(reason, "Couldn't change the agent. Try again.").replace(/\p{Cc}/gu, '').trim()].slice(0, 240).join('');
      setState({ owner, pending: false, error });
    }).finally(() => { captured.pending = false; });
  }, [captured, owner, change]);
  return { choose, pending: state.owner === owner && state.pending, error: state.owner === owner ? state.error : null };
}
