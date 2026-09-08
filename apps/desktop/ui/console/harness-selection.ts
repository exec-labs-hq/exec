/**
 * Which agent, and which of its models, a prompt surface is currently pointed
 * at.
 *
 * The inventory is process-wide and already owned by `harness-inventory.ts`.
 * What is left is per-surface: the choice itself, and the model catalog of the
 * chosen agent, which is read lazily because asking every installed agent for
 * its models on mount costs one process launch each.
 *
 * Three rules make the selection safe to submit at any moment:
 *
 * - the chosen agent is always one the inventory currently offers, so an agent
 *   that is uninstalled or disabled mid-session cannot be sent to;
 * - the chosen model is always one the chosen agent reported, so a model can
 *   never survive a change of agent;
 * - a failed catalog read is not cached, so selecting that agent again retries.
 *
 * `modelId` is empty for an agent whose models are not selectable. That is a
 * complete selection, not a missing one: native reads it as "use your default".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { HarnessModel } from '../../../../packages/core/src/harness-host/protocol.js';
import { getHarnessModels } from '../shared/ipc.js';
import { rememberHarnessModels } from './harness-model-cache.js';
import { useReadyHarnesses, type ReadyHarnesses } from './harness-inventory.js';

export interface HarnessSelection extends ReadyHarnesses {
  harnessId: string;
  modelId: string;
  models: HarnessModel[];
  modelsLoading: boolean;
  modelsLoadFailed: boolean;
  /** True once an agent is chosen. A model is optional; an agent is not. */
  ready: boolean;
  chooseHarness: (harnessId: string) => void;
  chooseModel: (modelId: string) => void;
  retryModels: () => void;
}

const defaultModelId = (models: readonly HarnessModel[]): string =>
  models.find((model) => model.isDefault)?.id ?? models[0]?.id ?? '';

/**
 * @param threadId The worktree the models are read in. Null suspends reading:
 * there is no workspace to resolve a model catalog against yet.
 */
export function useHarnessSelection(threadId: string | null): HarnessSelection {
  const inventory = useReadyHarnesses();
  const [harnessId, setHarnessId] = useState('');
  const [modelId, setModelId] = useState('');
  const [catalogs, setCatalogs] = useState<Record<string, HarnessModel[]>>({});
  const [loadingFor, setLoadingFor] = useState<string | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  // Read by the async catalog load to decide whether its answer still concerns
  // the agent on screen. State would be the value captured when it started.
  const harnessIdRef = useRef(harnessId);
  harnessIdRef.current = harnessId;
  const catalogsRef = useRef(catalogs);
  catalogsRef.current = catalogs;

  const offered = inventory.items;
  const harness = offered.find((item) => item.harnessId === harnessId) ?? null;
  const models = harness ? catalogs[harness.harnessId] ?? harness.models : [];

  // The selection follows the inventory rather than the other way around: an
  // agent that disappears is replaced by one that is actually offered.
  useEffect(() => {
    if (offered.length === 0) return;
    setHarnessId((current) =>
      current && offered.some((item) => item.harnessId === current)
        ? current
        : offered[0]!.harnessId);
  }, [offered]);

  const loadModels = useCallback((forHarnessId: string, force: boolean): void => {
    if (!threadId) return;
    const target = offered.find((item) => item.harnessId === forHarnessId);
    const selection = target?.capabilities.modelSelection;
    if (!target
      || selection === 'none'
      || selection === 'native_default_only'
      || (!force && catalogsRef.current[forHarnessId] !== undefined)) return;

    setFailedFor((current) => current === forHarnessId ? null : current);
    setLoadingFor(forHarnessId);
    void getHarnessModels(threadId, forHarnessId)
      .then((result) => {
        setCatalogs((current) => ({ ...current, [forHarnessId]: result.models }));
        // Shared with every other prompt surface, including the ones that have
        // no worktree of their own to read a catalog in.
        rememberHarnessModels(forHarnessId, result.models);
        if (harnessIdRef.current !== forHarnessId) return;
        setModelId((current) => current && result.models.some((model) => model.id === current)
          ? current
          : defaultModelId(result.models));
      })
      // Deliberately uncached: choosing this agent again must retry its catalog.
      .catch(() => setFailedFor(forHarnessId))
      .finally(() => setLoadingFor((current) => current === forHarnessId ? null : current));
  }, [offered, threadId]);

  // Keep the model honest about the agent, including on the first settle and
  // whenever a catalog arrives.
  useEffect(() => {
    if (!harness) {
      setModelId('');
      return;
    }
    const available = catalogsRef.current[harness.harnessId] ?? harness.models;
    setModelId((current) => current && available.some((model) => model.id === current)
      ? current
      : defaultModelId(available));
    loadModels(harness.harnessId, false);
  }, [harness, loadModels]);

  const chooseHarness = useCallback((next: string): void => {
    if (next === harnessIdRef.current) return;
    // Cleared rather than carried over: the effect above picks this agent's own
    // default, and a model id from another agent would be sent as if it were
    // this one's.
    setModelId('');
    setHarnessId(next);
  }, []);

  return {
    ...inventory,
    harnessId,
    modelId,
    models,
    modelsLoading: loadingFor === harnessId,
    modelsLoadFailed: failedFor === harnessId,
    ready: harness !== null,
    chooseHarness,
    chooseModel: setModelId,
    retryModels: useCallback(() => {
      if (harnessIdRef.current) loadModels(harnessIdRef.current, true);
    }, [loadModels]),
  };
}
