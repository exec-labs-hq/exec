import { useEffect, useRef, useState } from 'react';

import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { readLastChatAgent, rememberLastChatAgent, useReadyHarnesses } from '../../../agents/public.js';
import { rememberHarnessModels, useRememberedHarnessModels } from '../runtime/harness-model-cache.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import { defaultModel, resolveHarnessId, selectionKey } from '../model/selection.js';
import { composerTargetActions, keepChatErrorMessage, type ComposerTargetSwitch } from './composer-target-actions.js';
import { useComposerChatSelectionSync } from './useComposerChatSelectionSync.js';
import { useComposerEngineChange, type ComposerEngineChange } from './useComposerEngineChange.js';
import type { ComposerSendError } from './useComposerSubmissionState.js';

interface UseComposerTargetOptions {
  activeConversationId: string | null;
  activeHarnessId: string | null;
  activeModelId: string | null;
  documentTarget?: boolean;
  destination?: PromptDestinationOptions;
  dismissPicker: () => void;
  onClearCommands: () => void;
  onLoadModels: (harnessId: string) => Promise<HarnessModel[]>;
  onModelChange?: (modelId: string | null) => void;
  engineChange?: ComposerEngineChange;
  onKeepChatEngineChange?: (conversationId: string, selection: { harnessId: string; modelId: string | null }) => Promise<void>;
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
  documentTarget = false,
  destination,
  dismissPicker,
  onClearCommands,
  onLoadModels,
  onModelChange,
  engineChange,
  onKeepChatEngineChange,
  onSelectionChange,
  onTerminalAgentChange,
  releaseTerminalAgent,
  selectedRepositoryId: _selectedRepositoryId,
  terminalAgents,
  layout: _layout,
}: UseComposerTargetOptions) {
  const { items: inventory, status: inventoryStatus } = useReadyHarnesses();
  const scopedTarget = documentTarget;
  const [pickedHarnessId, setPickedHarnessId] = useState<string | null>(activeHarnessId);
  const [pickedTerminalAgent, setPickedTerminalAgent] = useState<TerminalPromptAgent | null>(null);
  const [lastUsed] = useState(readLastChatAgent);
  const [modelId, setModelId] = useState<string | null>(activeModelId);
  const [modelsByHarness, setModelsByHarness] = useState<Record<string, HarnessModel[]>>({});
  const [modelsLoadingFor, setModelsLoadingFor] = useState<string | null>(null);
  const [modelsLoadFailedFor, setModelsLoadFailedFor] = useState<string | null>(null);
  const [modelsLoadErrors, setModelsLoadErrors] = useState<Record<string, string>>({});
  const [pendingSwitch, setPendingSwitch] = useState<ComposerTargetSwitch | null>(null);
  const [armedSwitch, setArmedSwitch] = useState<ComposerTargetSwitch | null>(null);
  const boundConversation = activeConversationId !== null && !scopedTarget;
  const inPlace = engineChange !== undefined && boundConversation;
  const offeredTerminalAgents = terminalAgents;
  const explicitTerminal = scopedTarget ? null : pickedTerminalAgent;
  const offeredTerminal = explicitTerminal ? offeredTerminalAgents.find((agent) => agent.id === explicitTerminal.id) : undefined;
  const terminalUnavailable = explicitTerminal !== null && !offeredTerminal;
  const terminalAgent = offeredTerminal ?? explicitTerminal;
  const harnessId = terminalAgent ? null : resolveHarnessId({
    picked: inPlace ? activeHarnessId : pickedHarnessId,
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
  const selectedModel = inPlace ? activeModelId : modelId
    ?? models.find((model) => model.isDefault)?.id
    ?? models[0]?.id
    ?? defaultModel(harness)
    ?? (harnessId && lastUsed?.harnessId === harnessId ? lastUsed.modelId : null);
  const terminalDestination = destination?.terminalTabs.find(
    (terminal) => terminal.tabId === destination.selectedTerminalTabId,
  ) ?? null;
  const aimedTerminalAgent: TerminalPromptAgent | null = terminalUnavailable
    ? { ...explicitTerminal, name: explicitTerminal.name + ' (unavailable)' }
    : terminalAgent ?? (terminalDestination
      ? {
        id: terminalDestination.agentId ?? terminalDestination.tabId,
        name: terminalDestination.agentName,
        icon: terminalDestination.icon,
      }
      : null);
  const selectedHarnessIdRef = useRef<string | null>(harnessId);
  selectedHarnessIdRef.current = harnessId;
  const syncedHarnessRef = useRef<string | null>(activeHarnessId);
  const syncedModelRef = useRef<string | null>(activeModelId);
  const clearCommandsRef = useRef(onClearCommands);
  clearCommandsRef.current = onClearCommands;

  useComposerChatSelectionSync({
    activeConversationId, activeHarnessId, activeModelId, scopedTarget, armed: armedSwitch !== null,
    pickedHarnessId, modelId, syncedHarnessRef, syncedModelRef, setPickedHarnessId, setModelId,
    clearSwitches: () => { setPendingSwitch(null); setArmedSwitch(null); },
  });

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
    setModelsLoadErrors((current) => {
      if (!(nextHarnessId in current)) return current;
      const copy = { ...current };
      delete copy[nextHarnessId];
      return copy;
    });
    setModelsLoadingFor(nextHarnessId);
    void onLoadModels(nextHarnessId).then((loaded) => {
      rememberModelCatalog(nextHarnessId, loaded);
      if (selectedHarnessIdRef.current === nextHarnessId && activeConversationId === null) {
        setModelId((current) => current ?? loaded.find((model) => model.isDefault)?.id ?? loaded[0]?.id ?? null);
      }
    }).catch((error: unknown) => {
      const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code
        : null;
      const message = code === 'subscription_required'
        ? `Check your ${next.displayName} subscription and try again.`
        : code === 'needs_sign_in'
          ? `Sign in to ${next.displayName}, then try again.`
          : code === 'rate_limited'
            ? `${next.displayName} is rate-limited right now. Try again shortly.`
            : code === 'not_installed'
              ? `Install ${next.displayName}, then try again.`
              : null;
      if (message) setModelsLoadErrors((current) => ({ ...current, [nextHarnessId]: message }));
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
  // A conversation is frozen to the model it was created with. Reporting a pick
  // upward would overwrite that binding, and the next send would read "no
  // change" and resume the old conversation instead of starting the new one.
  const reportedModelChange = boundConversation ? undefined : onModelChange;
  const modelRef = useRef(reportedModelChange);
  modelRef.current = reportedModelChange;
  const terminalRef = useRef(onTerminalAgentChange);
  terminalRef.current = onTerminalAgentChange;
  useReportOnChange(selectionKey(harnessId, selectedModel), () => {
    modelRef.current?.(selectedModel);
    selectionRef.current?.(harnessId, selectedModel);
  });
  useReportOnChange(terminalAgent?.id ?? null, () => terminalRef.current?.(terminalAgent));
  useEffect(() => {
    if (releaseTerminalAgent) setPickedTerminalAgent(null);
  }, [releaseTerminalAgent]);

  const keepChatKey = JSON.stringify([onKeepChatEngineChange !== undefined, activeConversationId]);
  const keepChatEpochRef = useRef({ key: keepChatKey });
  const keepChatTicketRef = useRef<object | null>(null);
  if (keepChatEpochRef.current.key !== keepChatKey) {
    keepChatEpochRef.current = { key: keepChatKey };
    keepChatTicketRef.current = null;
  }
  const keepChatOwner = keepChatEpochRef.current;
  const keepChatMountedRef = useRef(true);
  useEffect(() => {
    keepChatMountedRef.current = true;
    return () => { keepChatMountedRef.current = false; };
  }, []);
  const [keepChatState, setKeepChatState] = useState<{ owner: object; busy: boolean; error: ComposerSendError | null } | null>(null);
  const keepChatPending = keepChatState?.owner === keepChatOwner && keepChatState.busy;
  const keepChatError = keepChatState?.owner === keepChatOwner ? keepChatState.error : null;
  const clearKeepChatError = () => setKeepChatState((current) => (
    current?.owner === keepChatOwner ? { ...current, error: null } : current
  ));

  const actions = composerTargetActions({
    activeHarnessId, activeModelId, boundConversation, currentHarnessId: harnessId,
    currentModelId: modelId, currentSelectedModel: selectedModel, currentTerminalAgent: terminalAgent,
    destination: scopedTarget ? undefined : destination, dismissPicker, inventory, models, modelsByHarness, onClearCommands,
    onClearKeepChatError: clearKeepChatError, onModelChange: reportedModelChange,
    onSelectionChange, setArmedSwitch, setModelId, setPendingSwitch, setPickedHarnessId,
    setPickedTerminalAgent, syncedHarnessRef, syncedModelRef,
  });
  const canKeepChatInPlace = onKeepChatEngineChange !== undefined && boundConversation && !inPlace;
  const keepThisChat = (): void => {
    if (!canKeepChatInPlace || !pendingSwitch || !activeConversationId) {
      actions.cancelSwitch();
      return;
    }
    if (keepChatTicketRef.current || keepChatPending) return;
    const nextHarnessId = pendingSwitch.harnessId ?? activeHarnessId;
    if (!nextHarnessId) {
      actions.cancelSwitch();
      return;
    }
    const nextModelId = pendingSwitch.modelId;
    const ticket = {};
    keepChatTicketRef.current = ticket;
    setKeepChatState({ owner: keepChatOwner, busy: true, error: null });
    const isActive = () =>
      keepChatMountedRef.current && keepChatEpochRef.current === keepChatOwner && keepChatTicketRef.current === ticket;
    void onKeepChatEngineChange(activeConversationId, { harnessId: nextHarnessId, modelId: nextModelId })
      .then(() => {
        if (!isActive()) return;
        actions.applyKeepChatSwitch(nextHarnessId, nextModelId);
        setKeepChatState({ owner: keepChatOwner, busy: false, error: null });
      })
      .catch((reason: unknown) => {
        if (!isActive()) return;
        setKeepChatState({
          owner: keepChatOwner,
          busy: false,
          error: { title: "Couldn't switch coding agent", text: '', message: keepChatErrorMessage(reason) },
        });
      })
      .finally(() => {
        if (isActive()) keepChatTicketRef.current = null;
      });
  };
  const engine = useComposerEngineChange({ config: inPlace ? engineChange : undefined,
    conversationId: activeConversationId, harnessId: activeHarnessId, modelId: activeModelId,
    dismissPicker, clearCommands: onClearCommands });

  return {
    aimedTerminalAgent, armedSwitch: inPlace ? null : armedSwitch, boundConversation, ...actions,
    canKeepChatInPlace, keepChatPending, keepThisChat,
    chooseHarness: inPlace ? engine.chooseHarness : actions.chooseHarness,
    chooseModel: inPlace ? engine.chooseModel : actions.chooseModel,
    clearPendingSwitch: () => setPendingSwitch(null), harness, harnessId,
    engineChanging: engine.changing || keepChatPending, engineChangeDisabled: engine.disabled || keepChatPending,
    engineError: engine.error ?? keepChatError,
    clearEngineError: () => { engine.clearError(); clearKeepChatError(); },
    nativeDefault: inPlace,
    inventory, inventoryStatus, loadModels, modelId: inPlace ? activeModelId : modelId, models,
    modelsLoadError: harnessId ? (modelsLoadErrors[harnessId] ?? null) : null,
    modelsLoadFailed: modelsLoadFailedFor === harnessId,
    modelsLoading: modelsLoadingFor === harnessId, offeredTerminalAgents, pendingSwitch: inPlace ? null : pendingSwitch, recordPreparedSession: (forHarnessId: string, loaded: HarnessModel[]) => {
      rememberModelCatalog(forHarnessId, loaded);
      rememberLastChatAgent(forHarnessId, selectedModel);
    }, selectedModel, terminalAgent, terminalDestination, terminalUnavailable,
  };
}
