import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import type { HarnessComposerProps } from '../model/contracts.js';
import type { ComposerSendError } from './useComposerSubmissionState.js';

export interface ComposerEngineChange {
  apply: NonNullable<HarnessComposerProps['onEngineChange']>;
  scope?: string | null;
  blocked: boolean;
}
type Selection = { harnessId: string; modelId: string | null };

/** Bot engine choices commit natively; the displayed binding always comes back from the owner. */
export function useComposerEngineChange({ config, conversationId, harnessId, modelId, dismissPicker, clearCommands }: {
  config?: ComposerEngineChange;
  conversationId: string | null;
  harnessId: string | null;
  modelId: string | null;
  dismissPicker: () => void;
  clearCommands: () => void;
}) {
  const key = JSON.stringify([config !== undefined, config?.scope ?? null, conversationId]);
  const epoch = useRef({ key });
  const pending = useRef<object | null>(null);
  if (epoch.current.key !== key) { epoch.current = { key }; pending.current = null; }
  const owner = epoch.current;
  const mounted = useRef(true);
  const [state, setState] = useState<{ owner: object; busy: boolean; error: ComposerSendError | null } | null>(null);
  const latest = useRef({ config, conversationId, harnessId, modelId, dismissPicker, clearCommands });
  latest.current = { config, conversationId, harnessId, modelId, dismissPicker, clearCommands };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const enabled = config !== undefined && conversationId !== null;
  const changing = state?.owner === owner && state.busy;
  const change = async (selection: Selection): Promise<void> => {
    if (!mounted.current || epoch.current !== owner) return;
    const current = latest.current;
    current.dismissPicker();
    if (!current.config || !current.conversationId || current.config.blocked || pending.current
      || (selection.harnessId === current.harnessId && selection.modelId === current.modelId)) return;
    const ticket = {};
    pending.current = ticket;
    setState({ owner, busy: true, error: null });
    const active = () => mounted.current && epoch.current === owner && pending.current === ticket;
    try {
      await current.config.apply(current.conversationId, selection);
      if (active()) { latest.current.clearCommands(); setState({ owner, busy: false, error: null }); }
    } catch (reason) {
      const loading = typeof reason === 'object' && reason !== null && 'code' in reason && reason.code === 'bot_identity_loading';
      if (active()) setState({ owner, busy: false, error: {
        title: "Couldn't change the bot's coding agent", text: '',
        message: loading ? 'This bot is still loading. Try again in a moment.'
          : errorMessage(reason, 'Your draft is kept. Choose an agent or model to try again.'),
      } });
    } finally {
      if (active()) pending.current = null;
    }
  };
  return {
    enabled, changing, disabled: enabled && (config.blocked || changing),
    error: state?.owner === owner ? state.error : null,
    clearError: () => setState(current => current?.owner === owner ? { ...current, error: null } : current),
    chooseHarness: (next: string) => { void change({ harnessId: next, modelId: next === harnessId ? modelId : null }); },
    chooseModel: (next: string) => { if (harnessId) void change({ harnessId, modelId: next || null }); },
  };
}
