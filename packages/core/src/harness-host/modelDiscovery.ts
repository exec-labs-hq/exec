/** Model-catalog discovery for `models.list`, extracted from `host.ts`. */

import type { HarnessAdapter } from './adapter.js';
import type { HarnessInventoryItem, HarnessModel } from './protocol.js';

export interface ModelDiscoveryRequest {
  readonly harnessId: string;
  readonly threadId: string;
  readonly worktreePath: string;
}

export interface ModelDiscoveryHooks {
  readonly nextSessionId: () => string;
  readonly forgetSession: (sessionId: string) => void;
  readonly inventoryFailure: (inventory: HarnessInventoryItem) => Error;
}

export async function discoverHarnessModels(
  adapter: HarnessAdapter,
  request: ModelDiscoveryRequest,
  hooks: ModelDiscoveryHooks,
): Promise<HarnessModel[]> {
  const inventory = await adapter.detect({});
  if (inventory.readiness !== 'ready') throw hooks.inventoryFailure(inventory);
  if (
    inventory.capabilities.modelSelection === 'none'
    || inventory.capabilities.modelSelection === 'native_default_only'
  ) {
    return [];
  }
  if (inventory.models.length > 0) return inventory.models;
  if (adapter.discoverModels) return adapter.discoverModels(request.worktreePath);
  const sessionId = hooks.nextSessionId();
  const ready = await adapter.create({
    sessionId,
    bindingGeneration: 0,
    threadId: request.threadId,
    worktreePath: request.worktreePath,
    transcriptProtocol: 'v1',
    ...(adapter.supportsToolFreeOutput === true ? { sessionMode: 'tool_free_output' as const } : {}),
  });
  try {
    return ready.models;
  } finally {
    await adapter.close(ready.session);
    hooks.forgetSession(sessionId);
  }
}
