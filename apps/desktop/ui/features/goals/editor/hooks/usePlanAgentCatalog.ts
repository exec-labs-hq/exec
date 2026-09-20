import { useCallback, useEffect, useRef, useState } from 'react';

import {
  getHarnessInventory,
  getPlanHarnessModels,
} from '../../../../platform/tauri/harness/catalog.js';
import type {
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { PlanDetail } from '../../model/contracts.js';
import type { PlanWorktreeBinding } from '../../model/runtime.js';

/** Owns plan-local agent discovery and per-harness model cache selection. */
export function usePlanAgentCatalog({
  binding,
  detail,
  isOwner,
}: {
  binding: PlanWorktreeBinding | null;
  detail: PlanDetail | null;
  isOwner: boolean;
}) {
  const [agents, setAgents] = useState<HarnessInventoryItem[]>([]);
  const [modelsByHarness, setModelsByHarness] = useState<Record<string, HarnessModel[]>>({});
  const modelsByHarnessRef = useRef<Record<string, HarnessModel[]>>({});
  const [modelsLoadingFor, setModelsLoadingFor] = useState<string | null>(null);
  const [modelLoadFailedFor, setModelLoadFailedFor] = useState<string | null>(null);
  const [selectedAgent, setSelectedAgent] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const selectedAgentRef = useRef(selectedAgent);
  selectedAgentRef.current = selectedAgent;

  useEffect(() => {
    if (!detail || !isOwner) return;
    const reviewRuns = detail.reviewRuns;
    let cancelled = false;
    void getHarnessInventory().then((inventory) => {
      if (cancelled) return;
      const ready = inventory.items.filter((item) => item.readiness === 'ready' && item.enabled === true);
      setAgents(ready);
      const latest = reviewRuns.find((run) => run.state === 'succeeded');
      const next = latest && ready.some((item) => item.harnessId === latest.harnessId)
        ? latest.harnessId
        : ready[0]?.harnessId ?? '';
      setSelectedAgent((current) => current && ready.some((item) => item.harnessId === current) ? current : next);
    }).catch(() => setAgents([]));
    return () => { cancelled = true; };
  }, [detail, isOwner]);

  const loadModels = useCallback((harnessId: string, force = false): void => {
    if (!binding) return;
    const harness = agents.find((agent) => agent.harnessId === harnessId);
    if (!harness
      || harness.capabilities.modelSelection === 'none'
      || harness.capabilities.modelSelection === 'native_default_only'
      || (!force && modelsByHarnessRef.current[harnessId] !== undefined)) return;

    setModelLoadFailedFor((current) => current === harnessId ? null : current);
    setModelsLoadingFor(harnessId);
    if (!binding.repositoryId) return;
    void getPlanHarnessModels(binding.planId, binding.repositoryId, harnessId)
      .then((result) => {
        const loaded = result.models;
        modelsByHarnessRef.current = { ...modelsByHarnessRef.current, [harnessId]: loaded };
        setModelsByHarness(modelsByHarnessRef.current);
        setModelLoadFailedFor((current) => current === harnessId ? null : current);
        if (selectedAgentRef.current === harnessId) {
          setSelectedModel((current) => current && loaded.some((model) => model.id === current)
            ? current
            : loaded.find((model) => model.isDefault)?.id ?? loaded[0]?.id ?? '');
        }
      })
      .catch(() => { setModelLoadFailedFor(harnessId); })
      .finally(() => { setModelsLoadingFor((current) => current === harnessId ? null : current); });
  }, [agents, binding]);

  useEffect(() => {
    if (!selectedAgent) {
      setSelectedModel('');
      return;
    }
    const available = modelsByHarnessRef.current[selectedAgent]
      ?? agents.find((agent) => agent.harnessId === selectedAgent)?.models
      ?? [];
    setSelectedModel((current) => current && available.some((model) => model.id === current)
      ? current
      : available.find((model) => model.isDefault)?.id ?? available[0]?.id ?? '');
    loadModels(selectedAgent);
  }, [agents, loadModels, selectedAgent]);

  const chooseAgent = useCallback((harnessId: string): void => {
    if (harnessId === selectedAgent) return;
    const nextModels = modelsByHarnessRef.current[harnessId]
      ?? agents.find((item) => item.harnessId === harnessId)?.models
      ?? [];
    setSelectedModel(nextModels.find((model) => model.isDefault)?.id ?? nextModels[0]?.id ?? '');
    setSelectedAgent(harnessId);
  }, [agents, selectedAgent]);

  const retryModels = useCallback((): void => {
    if (selectedAgent) loadModels(selectedAgent, true);
  }, [loadModels, selectedAgent]);
  const selectedHarness = agents.find((agent) => agent.harnessId === selectedAgent) ?? null;
  const models = selectedAgent
    ? modelsByHarness[selectedAgent] ?? selectedHarness?.models ?? []
    : [];

  return {
    agents,
    models,
    modelsLoading: modelsLoadingFor === selectedAgent,
    modelsLoadFailed: modelLoadFailedFor === selectedAgent,
    retryModels,
    selectedAgent,
    setSelectedAgent: chooseAgent,
    selectedModel,
    setSelectedModel,
  };
}
