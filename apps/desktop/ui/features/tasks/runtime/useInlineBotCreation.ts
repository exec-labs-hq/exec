import { useEffect, useState } from 'react';

import type { PersonalBotIdentity } from '../../../platform/tauri/harness/personal-identity.js';
import { rememberLastChatAgent } from '../../agents/public.js';
import { descriptionProblem, titleProblem } from '../model/identity-editor.js';
import { useBotFallbackAgent } from './useBotFallbackAgent.js';
import { usePersonalBotCreation } from './usePersonalBotCreation.js';

/**
 * Bot setup without a dialog, for a surface that lays the form out itself (onboarding).
 * It is the same creation as the dialog: one idempotent request id per draft, nothing started on
 * save, and the engine chosen by the shared fallback. The draft is kept for as long as the surface is
 * open and saved when the surface says so; `created` holds the saved bot, so saving twice never
 * creates a second one.
 */
export function useInlineBotCreation(accountId: string | null, onCreated: (identity: PersonalBotIdentity) => void) {
  const { status, fallback, chosen } = useBotFallbackAgent({ firstRun: true });
  const [created, setCreated] = useState<PersonalBotIdentity | null>(null);
  const creation = usePersonalBotCreation({
    accountId,
    agent: fallback,
    onCreated: (identity) => {
      rememberLastChatAgent(identity.harnessId, identity.modelId);
      setCreated(identity);
      onCreated(identity);
    },
  });
  const { open } = creation;
  useEffect(() => { if (created === null) open('sidebar'); }, [created, open]);
  const { draft } = creation;
  const problem = draft ? titleProblem(draft.title) ?? descriptionProblem(draft.description) : 'Give your bot a name.';
  return {
    created,
    draft: draft ?? { title: '', description: '', appearance: 'teal' as const },
    setDraft: creation.setDraft,
    saving: creation.saving,
    error: creation.error,
    /** Why saving is not possible yet, or null when it is. */
    blocker: fallback === null ? (status === 'loading' ? 'loading' as const : 'no_agent' as const) : problem ? 'invalid' as const : null,
    engineName: chosen ? chosen.displayName || chosen.harnessId : null,
    engineId: chosen?.harnessId ?? null,
    create: () => creation.create(null),
  };
}
