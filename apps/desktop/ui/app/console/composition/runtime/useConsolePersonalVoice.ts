import { rememberLastChatAgent } from '../../../../features/agents/public.js';
import { rememberLastPersonalBot, type AgentChoice } from '../../../../features/voice/public.js';
import { harnessPersonalIdentityGet } from '../../../../platform/tauri/harness/personal-identity.js';

interface Options {
  accountId: string | null;
  isCurrent: () => boolean;
}

/** Resolves the bot a call is aimed at, and remembers it once a spoken message is admitted. */
export function useConsolePersonalVoice(options: Options) {
  let resolved: AgentChoice | null = null;
  return {
    resolvePersonal: async (conversationId: string) => {
      if (!options.isCurrent()) throw new Error('This account is no longer active.');
      const result = await harnessPersonalIdentityGet(conversationId);
      if (!options.isCurrent()) throw new Error('This account is no longer active.');
      if (!result.ok) throw new Error('That bot is unavailable. Choose another bot.');
      const identity = result.identity;
      const agent = { harnessId: identity.harnessId, modelId: identity.modelId };
      resolved = agent;
      return { conversationId: identity.conversationId, scopeId: identity.scopeId, agent };
    },
    onAdmitted: (conversationId: string) => {
      if (!options.isCurrent()) return;
      rememberLastPersonalBot(options.accountId, conversationId);
      if (resolved && resolved.kind !== 'terminal') rememberLastChatAgent(resolved.harnessId, resolved.modelId);
    },
  };
}
