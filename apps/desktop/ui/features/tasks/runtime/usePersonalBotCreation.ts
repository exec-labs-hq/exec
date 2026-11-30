import { useCallback, useEffect, useRef, useState } from 'react';
import {
  harnessPersonalBotCreate, type PersonalBotCreateRequest, type PersonalBotIdentity,
} from '../../../platform/tauri/harness/personal-identity.js';
import { descriptionProblem, titleProblem, type IdentityDraft } from '../model/identity-editor.js';
import { setModelEffort } from '../../conversations/model-effort-public.js';
import { createLogger } from '../../../platform/logging/index.js';

export type BotCreationDraft = IdentityDraft;
export type BotCreationOrigin = 'sidebar' | 'voice' | 'composer';
export interface BotCreationAgent { harnessId: string; modelId: string | null }
export interface BotCreationEffort { modelId: string; effort: string }
interface Options {
  accountId: string | null;
  agent: BotCreationAgent | null;
  onCreated: (identity: PersonalBotIdentity, origin: BotCreationOrigin) => void;
}
const initialDraft = (): BotCreationDraft => ({ title: '', description: '', appearance: 'teal' });
const log = createLogger('tasks');

/** A setup draft owns its account and retry ID; no model starts when a bot is saved. */
export function usePersonalBotCreation(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const epoch = useRef({ accountId: options.accountId });
  if (epoch.current.accountId !== options.accountId) epoch.current = { accountId: options.accountId };
  const owner = epoch.current;
  const mounted = useRef(true);
  const setupSequence = useRef(0);
  const draftOwner = useRef<object | null>(null);
  const [state, setState] = useState<{ id: number; owner: typeof owner; origin: BotCreationOrigin; agent: BotCreationAgent | null; draft: BotCreationDraft } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const pending = useRef<object | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setState(null); setSaving(false); setError(null); pending.current = null; attempt.current = null; draftOwner.current = null; }, [options.accountId]);
  const open = useCallback((origin: BotCreationOrigin = 'sidebar', selection?: { agent: BotCreationAgent | null }) => {
    if (!latest.current.accountId || pending.current || draftOwner.current === epoch.current) return false;
    draftOwner.current = epoch.current;
    attempt.current = null;
    setError(null);
    setState({ id: ++setupSequence.current, owner: epoch.current, origin, agent: selection?.agent ?? latest.current.agent, draft: initialDraft() });
    return true;
  }, []);
  const close = useCallback(() => { if (!pending.current) { draftOwner.current = null; setState(null); setError(null); attempt.current = null; } }, []);
  const setDraft = useCallback((draft: BotCreationDraft) => {
    if (!pending.current) { setState(current => current ? { ...current, draft } : null); setError(null); }
  }, []);
  const setAgent = useCallback((agent: BotCreationAgent | null) => {
    if (!pending.current) { setState(current => current ? { ...current, agent } : null); setError(null); }
  }, []);
  /** Resolves true only once the bot is saved; false when nothing was saved, with `error` set for a failed save. */
  const create = useCallback(async (preference?: BotCreationEffort | null): Promise<boolean> => {
    if (!state || state.owner !== epoch.current || !owner.accountId || pending.current) return false;
    const agent = state.agent ?? latest.current.agent;
    if (!agent) { setError('Choose a coding agent to create this bot.'); return false; }
    const payload = { harness_id: agent.harnessId, model_id: agent.modelId,
      title: state.draft.title.trim(), description: state.draft.description.trim(),
      appearance: state.draft.appearance === 'default' ? 'teal' as const : state.draft.appearance };
    if (titleProblem(payload.title) || descriptionProblem(payload.description)) return false;
    const key = JSON.stringify([owner.accountId, payload]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const request: PersonalBotCreateRequest = { ...payload, conversation_id: attempt.current.id };
    const ticket = {};
    pending.current = ticket;
    setSaving(true); setError(null);
    const current = () => mounted.current && epoch.current === owner && pending.current === ticket;
    try {
      const result = await harnessPersonalBotCreate(request);
      if (!current()) return false;
      if (!result.ok) {
        log.warn('personal bot could not be created', { code: result.code === 'invalid_input' ? 'invalid_input' : 'unavailable' });
        setError(result.code === 'invalid_input' ? 'Check the bot name and description, then try again.' : "Couldn't create this bot. Your changes are kept. Try again.");
        return false;
      }
      if (preference && payload.model_id === preference.modelId && result.identity.modelId === preference.modelId
        && result.identity.harnessId === payload.harness_id) {
        setModelEffort(preference.modelId, preference.effort);
      }
      draftOwner.current = null; setState(null); attempt.current = null;
      latest.current.onCreated(result.identity, state.origin);
      return true;
    } catch (error) {
      if (current()) {
        if (!state.agent) setState((cur) => (cur ? { ...cur, agent } : null));
        log.warn('personal bot could not be created', { error, code: 'unavailable' });
        setError("Couldn't confirm this bot was created. Try again to check the same request.");
      }
      return false;
    } finally {
      if (current()) { pending.current = null; setSaving(false); }
    }
  }, [owner, state]);
  return { open, close, create, setDraft, setAgent, agent: state?.owner === owner ? state.agent ?? options.agent : null,
    setupId: state?.owner === owner ? state.id : null,
    draft: state?.owner === owner ? state.draft : null,
    saving: state?.owner === owner && saving, error: state?.owner === owner ? error : null };
}
