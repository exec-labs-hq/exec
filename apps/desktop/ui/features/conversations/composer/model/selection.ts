import type {
  HarnessCommand,
  HarnessInventoryItem,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';

/**
 * Which agent the composer offers.
 *
 * Order matters and each step is a rule, not a preference:
 *
 * 1. The person's pick wins, while that agent is still available. An agent
 *    that was disabled or removed cannot linger as a selection that would fail
 *    on send.
 * 2. Otherwise the open conversation's agent, which is immutable once bound.
 * 3. Otherwise, for an unbound draft only, the agent this person last sent to,
 *    and failing that OpenCode when available, then the first available one. Someone who configured an agent
 *    has already made this choice; making them make it again on every new chat
 *    is the bug, not the safeguard.
 *
 * A conversation bound to an agent that is not available resolves to nothing
 * rather than to a different agent: naming the wrong agent for saved history
 * would be a lie, and sending to it would be worse.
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
  // A remembered agent is a hint, never an authority: a tool can be uninstalled
  // between sessions, and a stored id is not evidence that it still exists.
  if (available(lastUsedHarnessId)) return lastUsedHarnessId;
  if (available('opencode')) return 'opencode';
  return inventory[0]?.harnessId ?? null;
}

export function defaultModel(item: HarnessInventoryItem | null): string | null {
  return item?.models.find((model) => model.isDefault)?.id ?? item?.models[0]?.id ?? null;
}

export function commandMatch(commands: HarnessCommand[], text: string): HarnessCommand[] {
  // Extract just the command part (before any space)
  const parts = text.slice(1).split(/\s+/);
  const commandQuery = parts[0]?.toLowerCase() ?? '';
  const hasArgument = parts.length > 1 || text.endsWith(' ');

  // If user is typing an argument, hide the palette
  if (hasArgument) return [];

  // Filter commands by partial match
  if (!commandQuery) return commands;
  return commands.filter((command) =>
    command.slash.slice(1).toLowerCase().includes(commandQuery)
      || command.title.toLowerCase().includes(commandQuery),
  );
}

/**
 * One key for a harness-and-model pair, so an unchanged pair compares equal.
 *
 * A tab separator rather than a template join, because a model ID may contain
 * most punctuation but never a control character.
 */
export function selectionKey(harnessId: string | null, modelId: string | null): string {
  return `${harnessId ?? ''}\t${modelId ?? ''}`;
}
