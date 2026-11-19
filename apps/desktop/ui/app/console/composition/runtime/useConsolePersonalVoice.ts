import { useRef } from 'react';

import { rememberLastChatAgent } from '../../../../features/agents/public.js';
import { rememberLastPersonalBot, type AgentChoice } from '../../../../features/voice/public.js';
import { harnessPersonalIdentityGet } from '../../../../platform/tauri/harness/personal-identity.js';

interface Options {
  accountId: string | null;
  creationId: string;
  revision: number;
  agent: AgentChoice | null;
  isCurrent: () => boolean;
  promote: (conversationId: string, expectedRevision: number) => void;
}

/** One creation identity per selection/engine, with late completion fenced from its replacement. */
export function useConsolePersonalVoice(options: Options) {
  const key = JSON.stringify([options.accountId, options.creationId, options.agent]);
  const owner = useRef({ key, requestId: crypto.randomUUID(), agent: null as AgentChoice | null, resolved: null as AgentChoice | null });
  if (owner.current.key !== key) owner.current = { key, requestId: crypto.randomUUID(), agent: null, resolved: null };
  const captured = owner.current;
  return {
    creationRequestId: captured.requestId,
    pinNewAgent: (agent: AgentChoice): AgentChoice => {
      captured.agent ??= { ...agent };
      return captured.agent;
    },
    resolvePersonal: async (conversationId: string) => {
      if (!options.isCurrent()) throw new Error('This account is no longer active.');
      const result = await harnessPersonalIdentityGet(conversationId);
      if (!options.isCurrent()) throw new Error('This account is no longer active.');
      if (!result.ok) throw new Error('That bot is unavailable. Choose another bot or New bot.');
      const identity = result.identity;
      const agent = { harnessId: identity.harnessId, modelId: identity.modelId };
      captured.resolved = agent;
      return { conversationId: identity.conversationId, scopeId: identity.scopeId, agent };
    },
    onAdmitted: (conversationId: string) => {
      if (!options.isCurrent()) return;
      rememberLastPersonalBot(options.accountId, conversationId);
      const used = captured.resolved ?? captured.agent ?? options.agent;
      if (used && used.kind !== 'terminal') rememberLastChatAgent(used.harnessId, used.modelId);
      if (owner.current === captured) options.promote(conversationId, options.revision);
    },
  };
}
