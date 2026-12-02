/**
 * Narrow contract for features that offer an agent's models without owning a worktree to load them
 * in. The Composer loads each catalog and remembers it; these read and add to that same memory, so
 * every prompt surface shows the same models and efforts.
 */
export {
  rememberHarnessModels,
  rememberedHarnessModels,
  setHarnessModelCacheAccountScope,
  useHarnessModelCacheAccountScope,
  useRememberedCatalogs,
} from './composer/runtime/harness-model-cache.js';
