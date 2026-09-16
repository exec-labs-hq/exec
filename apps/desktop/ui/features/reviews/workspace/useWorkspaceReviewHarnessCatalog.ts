import { useCallback, useRef, useState } from 'react';

import type {
  HarnessInventoryItem,
  HarnessModel,
  ModelsListResult,
} from '../../../../../../packages/core/src/harness-host/protocol.js';
import { useReadyHarnesses } from '../../agents/public.js';

export interface WorkspaceReviewHarnessCatalog {
  agents: HarnessInventoryItem[];
  modelsFor: (harnessId: string) => HarnessModel[];
  ensureModels: (harnessId: string) => void;
}

/** Review-local model cache with retryable catalog reads. */
export function useWorkspaceReviewHarnessCatalog(
  loadModels: ((harnessId: string) => Promise<ModelsListResult>) | null,
): WorkspaceReviewHarnessCatalog {
  const { items: agents } = useReadyHarnesses();
  const [models, setModels] = useState<Record<string, HarnessModel[]>>({});
  const requested = useRef<Set<string>>(new Set());
  const ensureModels = useCallback((harnessId: string): void => {
    if (!harnessId || !loadModels || requested.current.has(harnessId)) return;
    const agent = agents.find((item) => item.harnessId === harnessId);
    if (agent && (agent.capabilities.modelSelection === 'none'
      || agent.capabilities.modelSelection === 'native_default_only')) {
      requested.current.add(harnessId);
      setModels((current) => ({ ...current, [harnessId]: agent.models ?? [] }));
      return;
    }
    requested.current.add(harnessId);
    void loadModels(harnessId)
      .then((result) => setModels((current) => ({ ...current, [harnessId]: result.models })))
      .catch(() => { requested.current.delete(harnessId); });
  }, [agents, loadModels]);
  const modelsFor = useCallback((harnessId: string): HarnessModel[] => models[harnessId]
    ?? agents.find((item) => item.harnessId === harnessId)?.models ?? [], [agents, models]);
  return { agents, modelsFor, ensureModels };
}
