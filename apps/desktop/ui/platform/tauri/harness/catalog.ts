import type { ModelsListResult } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessInventory } from '../../../entities/harness/model/inventory.js';
import { invokeHarness } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** Refresh installed coding-harness status without exposing process details to React. */
export const getHarnessInventory = (harnessId?: string): Promise<HarnessInventory> =>
  isBrowserPreview
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeHarness<HarnessInventory>('harness_inventory', harnessId ? { harness_id: harnessId } : undefined);

/** Read one selected agent's native model catalog for a worktree. */
export const getHarnessModels = (threadId: string, harnessId: string): Promise<ModelsListResult> =>
  isBrowserPreview
    ? Promise.resolve({ op: 'models.list', harnessId, models: [] })
    : invokeHarness<ModelsListResult>('harness_models', {
      thread_id: threadId,
      harness_id: harnessId,
    });

/** Read an agent's model catalog before any bot or Project is chosen. */
export const getHarnessModelsUnscoped = (harnessId: string): Promise<ModelsListResult> =>
  isBrowserPreview
    ? Promise.resolve({ op: 'models.list', harnessId, models: [] })
    : invokeHarness<ModelsListResult>('harness_models', { harness_id: harnessId });

/** Discover models from an owned Project without creating a hidden worktree. */
export const getRepositoryHarnessModels = (repositoryId: string, harnessId: string): Promise<ModelsListResult> =>
  isBrowserPreview ? Promise.resolve({ op: 'models.list', harnessId, models: [] })
    : invokeHarness<ModelsListResult>('harness_models', { repository_id: repositoryId, harness_id: harnessId });
