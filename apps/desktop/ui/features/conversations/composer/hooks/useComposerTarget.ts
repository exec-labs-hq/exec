import { useEffect, useRef, useState } from 'react';

import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { readLastChatAgent, rememberLastChatAgent, useReadyHarnesses } from '../../../agents/public.js';
import { rememberHarnessModels, useRememberedHarnessModels } from '../runtime/harness-model-cache.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import { defaultModel, resolveHarnessId, selectionKey } from '../model/selection.js';
import { composerTargetActions, type ComposerTargetSwitch } from './composer-target-actions.js';

interface UseComposerTargetOptions {
  activeConversationId: string | null;
  activeHarnessId: string | null;
  activeModelId: string | null;
  destination?: PromptDestinationOptions;
  dismissPicker: () => void;
  onClearCommands: () => void;
  onLoadModels: (harnessId: string) => Promise<HarnessModel[]>;
  onModelChange?: (modelId: string | null) => void;
  onSelectionChange?: (harnessId: string | null, modelId: string | null) => void;
  onTerminalAgentChange?: (agent: TerminalPromptAgent | null) => void;
  releaseTerminalAgent: boolean;
  selectedRepositoryId: string | null;
  terminalAgents: readonly TerminalPromptAgent[];
  layout: 'home' | 'docked';
}

function useReportOnChange(key: string | null, report: () => void): void {
  const reportRef = useRef(report);
  reportRef.current = report;
  const lastKeyRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (lastKeyRef.current === key) return;
    lastKeyRef.current = key;
    reportRef.current();
  }, [key]);
}

/** Selection, catalog, and switch state for the one composer target. */
export function useComposerTarget({
  activeConversationId,
  activeHarnessId,
  activeModelId,
  destination,
  dismissPicker,
  onClearCommands,
  onLoadModels,
  onModelChange,
  onSelectionChange,
  onTerminalAgentChange,
  releaseTerminalAgent,
  selectedRepositoryId,
  terminalAgents,
  layout,
}: UseComposerTargetOptions) {
  const { items: inventory, status: inventoryStatus } = useReadyHarnesses();
  const [pickedHarnessId, setPickedHarnessId] = useState<string | null>(activeHarnessId);
  const [pickedTerminalAgentId, setPickedTerminalAgentId] = useState<string | null>(null);
  const [lastUsed] = useState(readLastChatAgent);
  const [modelId, setModelId] = useState<string | null>(activeModelId);
  const [modelsByHarness, setModelsByHarness] = useState<Record<string, HarnessModel[]>>({});
  const [modelsLoadingFor, setModelsLoadingFor] = useState<string | null>(null);
  const [modelsLoadFailedFor, setModelsLoadFailedFor] = useState<string | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<ComposerTargetSwitch | null>(null);
  const [armedSwitch, setArmedSwitch] = useState<ComposerTargetSwitch | null>(null);
  const boundConversation = activeConversationId !== null;
  const offeredTerminalAgents = layout === 'home' && selectedRepositoryId === null ? [] : terminalAgents;
  const terminalAgent = pickedTerminalAgentId
    ? offeredTerminalAgents.find((agent) => agent.id === pickedTerminalAgentId) ?? null
    : null;
  const harnessId = terminalAgent ? null : resolveHarnessId({
    picked: pickedHarnessId,
    conversationHarnessId: activeHarnessId,
    lastUsedHarnessId: lastUsed?.harnessId ?? null,
    boundToConversation: boundConversation,
    inventory,
  });
  const harness = inventory.find((item) => item.harnessId === harnessId) ?? null;
  const rememberedModels = useRememberedHarnessModels(harnessId);
  const models = harnessId
    ? modelsByHarness[harnessId] ?? (harness?.models?.length ? harness.models : rememberedModels)
    : [];
  const selectedModel = modelId
    ?? models.find((model) => model.isDefault)?.id
    ?? models[0]?.id
    ?? defaultModel(harness)
    ?? (harnessId && lastUsed?.harnessId === harnessId ? lastUsed.modelId : null);
  const terminalDestination = destination?.terminalTabs.find(
    (terminal) => terminal.tabId === destination.selectedTerminalTabId,
  ) ?? null;
  const aimedTerminalAgent: TerminalPromptAgent | null = terminalAgent
    ?? (terminalDestination
      ? {
        id: terminalDestination.agentId ?? terminalDestination.tabId,
        name: terminalDestination.agentName,
        icon: terminalDestination.icon,
      }
      : null);
  const selectedHarnessIdRef = useRef<string | null>(harnessId);
  selectedHarnessIdRef.current = harnessId;
  const previousConversationRef = useRef(activeConversationId);
  const syncedHarnessRef = useRef<string | null>(activeHarnessId);
  const syncedModelRef = useRef<string | null>(activeModelId);
  const clearCommandsRef = useRef(onClearCommands);
  clearCommandsRef.current = onClearCommands;

  useEffect(() => {
    const conversationChanged = activeConversationId !== previousConversationRef.current;
    previousConversationRef.current = activeConversationId;
    if (conversationChanged) {
      setPickedHarnessId(activeHarnessId);
      setModelId(activeModelId);
      syncedHarnessRef.current = activeHarnessId;
      syncedModelRef.current = activeModelId;
      setPendingSwitch(null);
      setArmedSwitch(null);
      return;
    }
    if (armedSwitch) return;
    if (activeHarnessId !== syncedHarnessRef.current) {
      syncedHarnessRef.current = activeHarnessId;
      setPickedHarnessId(activeHarnessId);
    }
    if (activeModelId !== syncedModelRef.current) {
      syncedModelRef.current = activeModelId;
      setModelId(activeModelId);
    }
  }, [activeConversationId, activeHarnessId, activeModelId, armedSwitch]);

  useEffect(() => {
    clearCommandsRef.current();
  }, [activeConversationId]);

  const rememberModelCatalog = (forHarnessId: string, loaded: HarnessModel[]): void => {
    setModelsByHarness((current) => ({ ...current, [forHarnessId]: loaded }));
    rememberHarnessModels(forHarnessId, loaded);
  };
  const loadModels = (nextHarnessId: string, force = false): void => {
    const next = inventory.find((item) => item.harnessId === nextHarnessId);
    if (!next || next.capabilities.modelSelection === 'none' || next.capabilities.modelSelection === 'native_default_only'
      || (!force && modelsByHarness[nextHarnessId] !== undefined)) return;
    setModelsLoadFailedFor((current) => current === nextHarnessId ? null : current);
    setModelsLoadingFor(nextHarnessId);
    void onLoadModels(nextHarnessId).then((loaded) => {
      rememberModelCatalog(nextHarnessId, loaded);
      if (selectedHarnessIdRef.current === nextHarnessId && activeConversationId === null) {
        setModelId((current) => current ?? loaded.find((model) => model.isDefault)?.id ?? loaded[0]?.id ?? null);
      }
    }).catch(() => {
      setModelsLoadFailedFor(nextHarnessId);
    }).finally(() => {
      setModelsLoadingFor((current) => current === nextHarnessId ? null : current);
    });
  };
  useEffect(() => {
    if (harnessId) loadModels(harnessId);
  }, [harnessId, inventory]);

  const selectionRef = useRef(onSelectionChange);
  selectionRef.current = onSelectionChange;
  const modelRef = useRef(onModelChange);
  modelRef.current = onModelChange;
  const terminalRef = useRef(onTerminalAgentChange);
  terminalRef.current = onTerminalAgentChange;
  useReportOnChange(selectionKey(harnessId, selectedModel), () => {
    modelRef.current?.(selectedModel);
    selectionRef.current?.(harnessId, selectedModel);
  });
  useReportOnChange(terminalAgent?.id ?? null, () => terminalRef.current?.(terminalAgent));
  useEffect(() => {
    if (releaseTerminalAgent) setPickedTerminalAgentId(null);
  }, [releaseTerminalAgent]);

  const actions = composerTargetActions({
    activeHarnessId, activeModelId, boundConversation, currentHarnessId: harnessId,
    currentModelId: modelId, currentSelectedModel: selectedModel, currentTerminalAgent: terminalAgent,
    destination, dismissPicker, inventory, models, modelsByHarness, onClearCommands, onModelChange,
    onSelectionChange, pendingSwitch, setArmedSwitch, setModelId, setPendingSwitch, setPickedHarnessId,
    setPickedTerminalAgentId, syncedHarnessRef, syncedModelRef,
  });

  return {
    aimedTerminalAgent, armedSwitch, boundConversation, ...actions, clearPendingSwitch: () => setPendingSwitch(null), harness, harnessId,
    inventory, inventoryStatus, loadModels, modelId, models, modelsLoadFailed: modelsLoadFailedFor === harnessId,
    modelsLoading: modelsLoadingFor === harnessId, offeredTerminalAgents, pendingSwitch, recordPreparedSession: (forHarnessId: string, loaded: HarnessModel[]) => {
      rememberModelCatalog(forHarnessId, loaded);
      rememberLastChatAgent(forHarnessId, selectedModel);
    }, selectedModel, terminalAgent, terminalDestination,
  };
}
