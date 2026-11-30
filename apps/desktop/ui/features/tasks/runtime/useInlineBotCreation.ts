import { useEffect, useRef, useState } from 'react';

import type { PersonalBotIdentity } from '../../../platform/tauri/harness/personal-identity.js';
import { rememberLastChatAgent } from '../../agents/public.js';
import { descriptionProblem, titleProblem } from '../model/identity-editor.js';
import { useBotFallbackAgent } from './useBotFallbackAgent.js';
import { usePersonalBotCreation } from './usePersonalBotCreation.js';

/**
 * Bot setup without a dialog, for a surface that lays the form out itself (onboarding).
 * It is the same creation as the dialog: one idempotent request id per draft, nothing started on
 * save, and the engine chosen by the shared fallback. The draft is kept for as long as the surface is
 * open and saved when the surface says so; `created` holds the saved bot per account, so saving twice
 * never creates a second one.
 */
export function useInlineBotCreation(accountId: string | null, onCreated: (identity: PersonalBotIdentity) => void) {
  const { status, fallback, chosen } = useBotFallbackAgent({ firstRun: true });
  const [createdState, setCreatedState] = useState<{ accountId: string; identity: PersonalBotIdentity } | null>(null);
  const created = accountId !== null && createdState?.accountId === accountId ? createdState.identity : null;
  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId;
  const creation = usePersonalBotCreation({
    accountId,
    agent: fallback,
    onCreated: (identity) => {
      rememberLastChatAgent(identity.harnessId, identity.modelId);
      if (accountIdRef.current !== null) setCreatedState({ accountId: accountIdRef.current, identity });
      onCreated(identity);
    },
  });
  const { open, setAgent, saving } = creation;
  useEffect(() => {
    if (created === null && accountId !== null) open('sidebar');
  }, [accountId, created, open]);
  const syncedAgentKey = `${accountId ?? ''}:${fallback?.harnessId ?? ''}:${fallback?.modelId ?? ''}`;
  const appliedAgentKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (created !== null || saving || accountId === null) return;
    if (appliedAgentKeyRef.current === syncedAgentKey) return;
    appliedAgentKeyRef.current = syncedAgentKey;
    setAgent(fallback);
  }, [accountId, created, saving, fallback, setAgent, syncedAgentKey]);
  const { draft } = creation;
  const problem = draft ? titleProblem(draft.title) ?? descriptionProblem(draft.description) : 'Give your bot a name.';
  return {
    created,
    draft: draft ?? { title: '', description: '', appearance: 'teal' as const },
    setDraft: creation.setDraft,
    saving,
    error: creation.error,
    /** Why saving is not possible yet, or null when it is. */
    blocker: fallback === null ? (status === 'loading' ? 'loading' as const : 'no_agent' as const) : problem ? 'invalid' as const : null,
    engineName: chosen ? chosen.displayName || chosen.harnessId : null,
    engineId: chosen?.harnessId ?? null,
    engineModel: chosen?.models?.find((model) => model.id === fallback?.modelId) ?? null,
    create: () => (created !== null ? Promise.resolve(true) : creation.create(null)),
  };
}
