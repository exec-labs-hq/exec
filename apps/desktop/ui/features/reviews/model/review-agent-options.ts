import type { HarnessInventoryItem, HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalAgentCatalogItem } from '../../../platform/tauri/terminal/catalog.js';

export interface ReviewAgentOption {
  key: string;
  kind: 'managed' | 'terminal';
  id: string;
  displayName: string;
  icon: string;
  subtitle: string;
  harness?: HarnessInventoryItem;
  terminal?: TerminalAgentCatalogItem;
}

/**
 * Builds a unified list of available review coding agents,
 * interleaving ready managed harnesses and launchable terminal agents.
 */
export function buildReviewAgentOptions(
  readyHarnesses: readonly HarnessInventoryItem[],
  launchableTerminals: readonly TerminalAgentCatalogItem[],
): ReviewAgentOption[] {
  const managed: ReviewAgentOption[] = readyHarnesses.map((item) => ({
    key: `managed:${item.harnessId}`,
    kind: 'managed',
    id: item.harnessId,
    displayName: item.displayName,
    icon: item.harnessId,
    subtitle: item.version ? `Version ${item.version}` : 'Interactive session',
    harness: item,
  }));

  const terminal: ReviewAgentOption[] = launchableTerminals.map((item) => ({
    key: `terminal:${item.id}`,
    kind: 'terminal',
    id: item.id,
    displayName: item.displayName,
    icon: item.icon,
    subtitle: item.version ? `Version ${item.version}` : 'CLI session',
    terminal: item,
  }));

  return [...managed, ...terminal];
}

export function defaultReviewModel(models: readonly HarnessModel[]): string | null {
  return models.find((model) => model.isDefault)?.id ?? models[0]?.id ?? null;
}
