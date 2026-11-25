import { useEffect, useMemo, useState } from 'react';

import type { HarnessModel, HarnessModelEffort } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { showErrorToast } from '../../../components/toast.js';
import { useReadyHarnesses } from '../../agents/public.js';
import { defaultModelEffort, modelEffortLabel } from '../../conversations/public.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from '../../terminal/public.js';
import { getHarnessModels } from '../../../platform/tauri/harness/catalog.js';
import { reviewerLabel, type ReviewDestination } from '../model/review-request.js';
import {
  buildReviewAgentOptions,
  defaultReviewModel,
  type ReviewAgentOption,
} from '../model/review-agent-options.js';

export interface ReviewAgentSelectionState {
  agents: ReviewAgentOption[];
  selectedKey: string;
  selectedAgent: ReviewAgentOption | null;
  models: HarnessModel[];
  loadingModels: boolean;
  effectiveModelId: string | null;
  /** The selected model's effort ladder, empty when it has no effort dial. */
  efforts: readonly HarnessModelEffort[];
  effectiveEffort: string | null;
  canSubmit: boolean;
  selectAgent: (key: string) => void;
  selectModel: (modelId: string | null) => void;
  selectEffort: (effort: string) => void;
  createDestination: () => ReviewDestination | null;
}

export function useReviewAgentSelection(
  open: boolean,
  threadId: string | null,
): ReviewAgentSelectionState {
  const { items: readyHarnesses } = useReadyHarnesses();
  const { items: terminalItems } = useTerminalAgentCatalog();
  const terminals = useMemo(() => launchableTerminalAgents(terminalItems), [terminalItems]);

  const agents = useMemo<ReviewAgentOption[]>(
    () => buildReviewAgentOptions(readyHarnesses, terminals),
    [readyHarnesses, terminals],
  );

  const [selectedKey, setSelectedKey] = useState<string>('');
  const [liveModels, setLiveModels] = useState<HarnessModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelId, setModelId] = useState<string | null>(null);
  const [effort, setEffort] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelectedKey((current) => {
      if (current && agents.some((agent) => agent.key === current)) {
        return current;
      }
      return agents[0]?.key ?? '';
    });
  }, [agents, open]);

  const selectedAgent = useMemo(
    () => agents.find((agent) => agent.key === selectedKey) ?? null,
    [agents, selectedKey],
  );

  const selectedAgentId = selectedAgent?.kind === 'managed' ? selectedAgent.id : null;
  const harnessCapabilities = selectedAgent?.harness?.capabilities.modelSelection;
  const fallbackModels = selectedAgent?.harness?.models;

  useEffect(() => {
    if (!open || !threadId || !selectedAgentId) {
      setLiveModels([]);
      setLoadingModels(false);
      return;
    }

    if (
      harnessCapabilities === 'none'
      || harnessCapabilities === 'native_default_only'
    ) {
      setLiveModels(fallbackModels ?? []);
      setLoadingModels(false);
      return;
    }

    let active = true;
    setLoadingModels(true);
    void getHarnessModels(threadId, selectedAgentId)
      .then((result) => {
        if (!active) return;
        setLiveModels(result.models);
      })
      .catch(() => {
        if (!active) return;
        const fallback = fallbackModels ?? [];
        setLiveModels(fallback);
        if (fallback.length === 0) {
          showErrorToast("Couldn't load reviewer models. Using default model.", 'review:models');
        }
      })
      .finally(() => {
        if (active) setLoadingModels(false);
      });

    return () => {
      active = false;
    };
  }, [fallbackModels, harnessCapabilities, open, selectedAgentId, threadId]);

  const models = useMemo(() => {
    if (selectedAgent?.kind !== 'managed') return [];
    if (liveModels.length > 0) return liveModels;
    return selectedAgent.harness?.models ?? [];
  }, [liveModels, selectedAgent]);

  const effectiveModelId = useMemo(() => {
    if (selectedAgent?.kind !== 'managed') return null;
    if (modelId && models.some((m) => m.id === modelId)) {
      return modelId;
    }
    return defaultReviewModel(models);
  }, [modelId, models, selectedAgent]);

  const selectedModel = models.find((model) => model.id === effectiveModelId) ?? null;
  const efforts = selectedModel?.efforts ?? [];
  // A chosen effort must still be offered by the selected model.
  const effectiveEffort = effort !== null && efforts.some((rung) => rung.id === effort)
    ? effort
    : defaultModelEffort(selectedModel);

  const canSubmit = useMemo(() => {
    if (!selectedAgent) return false;
    if (selectedAgent.kind === 'managed') {
      const harness = selectedAgent.harness;
      const requiresModel = harness?.capabilities.modelSelection !== 'none'
        && harness?.capabilities.modelSelection !== 'native_default_only'
        && models.length > 0;
      return requiresModel ? Boolean(effectiveModelId) : true;
    }
    return Boolean(selectedAgent.terminal);
  }, [effectiveModelId, models.length, selectedAgent]);

  const selectAgent = (key: string): void => {
    setSelectedKey(key);
    setModelId(null);
    setEffort(null);
  };

  const selectModel = (nextModelId: string | null): void => {
    setModelId(nextModelId);
    setEffort(null);
  };

  const selectEffort = (nextEffort: string): void => {
    setEffort(nextEffort);
  };

  const createDestination = (): ReviewDestination | null => {
    if (!canSubmit || !selectedAgent) return null;
    if (selectedAgent.kind === 'managed') {
      return {
        kind: 'managed',
        harnessId: selectedAgent.id,
        modelId: effectiveModelId,
        effort: effectiveEffort,
        reviewer: reviewerLabel([
          selectedAgent.displayName,
          selectedModel?.displayName,
          effectiveEffort === null ? null : modelEffortLabel(effectiveEffort),
        ]),
      };
    }
    if (selectedAgent.kind === 'terminal' && selectedAgent.terminal) {
      return {
        kind: 'terminal',
        agentId: selectedAgent.terminal.id,
        agentName: selectedAgent.terminal.displayName,
        icon: selectedAgent.terminal.icon,
        acceptsLaunchPrompt: selectedAgent.terminal.acceptsLaunchPrompt,
        modelId: 'native-default',
        reviewer: reviewerLabel([selectedAgent.terminal.displayName]),
      };
    }
    return null;
  };

  return {
    agents,
    selectedKey,
    selectedAgent,
    models,
    loadingModels,
    effectiveModelId,
    efforts,
    effectiveEffort,
    canSubmit,
    selectAgent,
    selectModel,
    selectEffort,
    createDestination,
  };
}
