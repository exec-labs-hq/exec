import { useEffect, useRef } from 'react';

import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { AvailableHarness } from '../../../entities/harness/model/inventory.js';
import { rememberHarnessModels, useRememberedCatalogs } from '../../conversations/harness-catalog-public.js';

/** An agent that cannot change its model, or only ever uses its own, has no catalog to choose from. */
export const hasModelCatalog = (item: AvailableHarness): boolean =>
  item.capabilities.modelSelection !== 'none' && item.capabilities.modelSelection !== 'native_default_only';

/**
 * The models one agent offers, as the Composer sees them.
 *
 * Why: an inventory item's own `models` is empty for most agents, because a catalog is read from the
 * agent on demand. The Composer reads it when an agent is selected and remembers it, so a surface with
 * no Composer of its own reads that memory, and when nobody has selected the agent yet asks for its
 * catalog once. A failed read is retried the next time `enabled` turns on, and an agent that cannot
 * change its model is never asked. An empty answer is not remembered, so it is not taken for a catalog.
 */
export function useHarnessModels(
  item: AvailableHarness | null,
  loadModels: (harnessId: string) => Promise<readonly HarnessModel[]>,
  enabled: boolean,
  selectedHarnessId?: string,
): readonly HarnessModel[] {
  const remembered = useRememberedCatalogs();
  const tried = useRef(new Set<string>());
  const load = useRef(loadModels);
  const retained = useRef<{ harnessId: string; models: readonly HarnessModel[] } | null>(null);
  load.current = loadModels;
  // An open Task retains its binding during an inventory refresh. Its known catalog remains valid
  // for effort controls; an absent entry never authorizes a fresh model-discovery request.
  const harnessId = item === null ? selectedHarnessId ?? null : hasModelCatalog(item) ? item.harnessId : null;
  const listed = item !== null && item.models.length > 0;
  const known = harnessId !== null && remembered[harnessId] !== undefined;
  const current = harnessId === null ? [] : remembered[harnessId] ?? item?.models ?? [];
  if (harnessId !== null && current.length > 0) retained.current = { harnessId, models: current };

  useEffect(() => {
    if (!enabled) tried.current.clear();
  }, [enabled]);

  useEffect(() => {
    if (!enabled || item === null || harnessId === null || listed || known || tried.current.has(harnessId)) return;
    tried.current.add(harnessId);
    // Remembered even if the agent has changed meanwhile: the memory is shared, and it is the answer.
    load.current(harnessId).then((models) => rememberHarnessModels(harnessId, models)).catch(() => undefined);
  }, [enabled, item, harnessId, listed, known]);

  if (harnessId === null) return [];
  return current.length > 0 ? current : item === null && retained.current?.harnessId === harnessId ? retained.current.models : [];
}
