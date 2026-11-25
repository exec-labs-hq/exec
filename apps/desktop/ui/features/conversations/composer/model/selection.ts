import type {
  HarnessCommand,
  HarnessInventoryItem,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';

export { resolveHarnessId } from '../../../../entities/harness/model/selection.js';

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
