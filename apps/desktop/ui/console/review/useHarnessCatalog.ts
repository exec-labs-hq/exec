/**
 * Which agents can review, and which models each of them offers.
 *
 * Review needs a catalog that is independent of the composer's: a person may
 * write with one agent and want a different one to review, and the two
 * selections must not move each other. The model loader is injected because a
 * plan resolves models through its private execution scope while a workspace
 * resolves them through its thread - the caching, readiness, and failure
 * behaviour around that call is identical and lives here once.
 */
import { useCallback, useRef, useState } from "react";
import { useReadyHarnesses } from "../harness-inventory.js";
import type {
  HarnessInventoryItem,
  HarnessModel,
  ModelsListResult,
} from "../../../../../packages/core/src/harness-host/protocol.js";

export interface HarnessCatalog {
  /** Installed, ready, and enabled agents, in inventory order. */
  agents: HarnessInventoryItem[];
  /**
   * Models known for one agent.
   *
   * An empty list means "not loaded yet" as often as it means "none", so a
   * caller must not treat it as proof that a remembered model is gone.
   */
  modelsFor: (harnessId: string) => HarnessModel[];
  /** Ensure one agent's catalog is loaded. Safe to call on every render. */
  ensureModels: (harnessId: string) => void;
}

export function useHarnessCatalog(
  loadModels: ((harnessId: string) => Promise<ModelsListResult>) | null,
): HarnessCatalog {
  // Shared with every other prompt surface, so a host that was down when this
  // panel opened cannot leave review believing there are no agents.
  const { items: agents } = useReadyHarnesses();
  const [models, setModels] = useState<Record<string, HarnessModel[]>>({});
  // Requests already in flight or already answered. A ref rather than state so
  // that starting a fetch cannot itself trigger the render that starts it again.
  const requested = useRef<Set<string>>(new Set());

  const ensureModels = useCallback((harnessId: string): void => {
    if (!harnessId || !loadModels || requested.current.has(harnessId)) return;
    const agent = agents.find((item) => item.harnessId === harnessId);
    // Some agents expose no model choice at all. Asking would be a round trip
    // whose answer is always the same empty list.
    if (agent && (agent.capabilities.modelSelection === "none"
      || agent.capabilities.modelSelection === "native_default_only")) {
      requested.current.add(harnessId);
      setModels((current) => ({ ...current, [harnessId]: agent.models ?? [] }));
      return;
    }
    requested.current.add(harnessId);
    void loadModels(harnessId)
      .then((result) => setModels((current) => ({ ...current, [harnessId]: result.models })))
      .catch(() => {
        // Allow a later attempt: a transient failure must not permanently
        // present an agent as having no models.
        requested.current.delete(harnessId);
      });
  }, [agents, loadModels]);

  const modelsFor = useCallback(
    (harnessId: string): HarnessModel[] => models[harnessId]
      ?? agents.find((item) => item.harnessId === harnessId)?.models
      ?? [],
    [agents, models],
  );

  return { agents, modelsFor, ensureModels };
}
