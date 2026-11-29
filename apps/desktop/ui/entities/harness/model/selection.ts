import type { HarnessInventoryItem } from '../../../../../../packages/core/src/harness-host/protocol.js';

/**
 * The default managed coding agent ID when no conversation, explicit pick, or
 * previously used agent applies. Kept in step with `DEFAULT_AGENT` in
 * `exec-domain::orchestration::builtins`.
 */
export const DEFAULT_AGENT_ID = 'antigravity_cli';

/**
 * Which agent the composer offers.
 *
 * Order matters and each step is a rule, not a preference:
 *
 * 1. The person's pick wins, while that agent is still available.
 * 2. Otherwise the open conversation's agent, which is immutable once bound.
 * 3. Otherwise, for an unbound draft only, the agent this person last sent to,
 *    and failing that Antigravity (`DEFAULT_AGENT_ID`) when available, then the first available one.
 *
 * A conversation bound to an agent that is not available resolves to nothing
 * rather than to a different agent.
 */
export function resolveHarnessId({
  picked,
  conversationHarnessId,
  lastUsedHarnessId,
  boundToConversation,
  inventory,
}: {
  picked: string | null;
  conversationHarnessId: string | null;
  lastUsedHarnessId: string | null;
  boundToConversation: boolean;
  inventory: HarnessInventoryItem[];
}): string | null {
  const available = (id: string | null): boolean =>
    id !== null && inventory.some((item) => item.harnessId === id);
  if (available(picked)) return picked;
  if (available(conversationHarnessId)) return conversationHarnessId;
  if (boundToConversation) return null;
  if (available(lastUsedHarnessId)) return lastUsedHarnessId;
  if (available(DEFAULT_AGENT_ID)) return DEFAULT_AGENT_ID;
  return inventory[0]?.harnessId ?? null;
}
