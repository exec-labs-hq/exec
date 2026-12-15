import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type {
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';
import { defaultModel } from '../model/selection.js';

export interface ComposerTargetSwitch {
  readonly harnessId: string | null;
  readonly modelId: string | null;
  readonly label: string;
}

export function keepChatErrorMessage(reason: unknown): string {
  const code = typeof reason === 'object' && reason !== null && 'code' in reason && typeof reason.code === 'string'
    ? reason.code
    : null;
  if (code === 'conversation_busy') {
    return 'Wait for the current response to finish, then try switching again. Your draft is kept.';
  }
  if (code === 'harness_unavailable') {
    return 'That coding agent is unavailable right now. Your draft is kept.';
  }
  if (code === 'invalid_model') {
    return 'That model is unavailable for this agent. Choose another model to try again. Your draft is kept.';
  }
  return errorMessage(reason, 'Your draft is kept. Choose an agent or model to try again.');
}

type StringSetter = Dispatch<SetStateAction<string | null>>;
type SwitchSetter = Dispatch<SetStateAction<ComposerTargetSwitch | null>>;

interface ComposerTargetActionOptions {
  activeHarnessId: string | null;
  activeModelId: string | null;
  boundConversation: boolean;
  currentHarnessId: string | null;
  currentModelId: string | null;
  currentSelectedModel: string | null;
  currentTerminalAgent: TerminalPromptAgent | null;
  destination?: PromptDestinationOptions;
  dismissPicker: () => void;
  inventory: HarnessInventoryItem[];
  models: HarnessModel[];
  modelsByHarness: Record<string, HarnessModel[]>;
  onClearCommands: () => void;
  onClearKeepChatError?: () => void;
  onModelChange?: (modelId: string | null) => void;
  onSelectionChange?: (harnessId: string | null, modelId: string | null) => void;
  setArmedSwitch: SwitchSetter;
  setModelId: StringSetter;
  setPendingSwitch: SwitchSetter;
  setPickedHarnessId: StringSetter;
  setPickedTerminalAgent: Dispatch<SetStateAction<TerminalPromptAgent | null>>;
  syncedHarnessRef: MutableRefObject<string | null>;
  syncedModelRef: MutableRefObject<string | null>;
}

/** Target-change handlers keep the pending/armed conversation contract together. */
export function composerTargetActions({
  activeHarnessId,
  activeModelId,
  boundConversation,
  currentHarnessId,
  currentModelId,
  currentSelectedModel,
  currentTerminalAgent,
  destination,
  dismissPicker,
  inventory,
  models,
  modelsByHarness,
  onClearCommands,
  onClearKeepChatError,
  onModelChange,
  onSelectionChange,
  setArmedSwitch,
  setModelId,
  setPendingSwitch,
  setPickedHarnessId,
  setPickedTerminalAgent,
  syncedHarnessRef,
  syncedModelRef,
}: ComposerTargetActionOptions) {
  const chooseHarness = (nextHarnessId: string): void => {
    const next = inventory.find((item) => item.harnessId === nextHarnessId) ?? null;
    if (!next) return;
    dismissPicker();
    if (nextHarnessId === (boundConversation ? activeHarnessId : currentHarnessId)
      && (boundConversation || !currentTerminalAgent)) {
      if (currentTerminalAgent || destination?.selectedTerminalTabId) {
        setPickedTerminalAgent(null);
        destination?.onSelectConversation();
        onClearCommands();
      }
      return;
    }
    if (boundConversation) {
      onClearKeepChatError?.();
      const available = modelsByHarness[nextHarnessId] ?? next.models ?? [];
      const nextModel = available.find((model) => model.isDefault)?.id ?? available[0]?.id ?? defaultModel(next);
      setPendingSwitch({ harnessId: nextHarnessId, modelId: nextModel, label: next.displayName });
      return;
    }
    setPickedTerminalAgent(null);
    setPickedHarnessId(nextHarnessId);
    syncedHarnessRef.current = nextHarnessId;
    const available = modelsByHarness[nextHarnessId] ?? next.models ?? [];
    const nextModel = available.find((model) => model.isDefault)?.id ?? available[0]?.id ?? defaultModel(next);
    setModelId(nextModel);
    syncedModelRef.current = nextModel;
    onModelChange?.(nextModel);
    onSelectionChange?.(nextHarnessId, nextModel);
    onClearCommands();
    destination?.onSelectConversation();
  };
  const chooseTerminalAgent = (agent: TerminalPromptAgent): void => {
    const running = destination?.terminalTabs.find((terminal) => terminal.agentId === agent.id);
    if (running) {
      setPickedTerminalAgent(null);
      destination?.onSelectTerminalTab(running.tabId);
    } else {
      setPickedTerminalAgent(agent);
      destination?.onSelectConversation();
    }
    onClearCommands();
    dismissPicker();
  };
  const chooseModel = (nextModelId: string): void => {
    dismissPicker();
    if (nextModelId === currentModelId && nextModelId === currentSelectedModel) return;
    if (boundConversation) {
      if (nextModelId !== currentSelectedModel) {
        const label = models.find((model) => model.id === nextModelId)?.displayName ?? nextModelId ?? 'its default model';
        onClearKeepChatError?.();
        setPendingSwitch({ harnessId: null, modelId: nextModelId, label });
      }
      return;
    }
    setModelId(nextModelId);
    syncedModelRef.current = nextModelId;
    onModelChange?.(nextModelId);
    onSelectionChange?.(currentHarnessId, nextModelId);
    onClearCommands();
  };
  const confirmSwitch = (next: ComposerTargetSwitch): void => {
    if (next.harnessId) {
      setPickedTerminalAgent(null);
      setPickedHarnessId(next.harnessId);
      syncedHarnessRef.current = next.harnessId;
      destination?.onSelectConversation();
    }
    setModelId(next.modelId);
    syncedModelRef.current = next.modelId;
    onModelChange?.(next.modelId);
    onSelectionChange?.(next.harnessId ?? currentHarnessId, next.modelId);
    onClearCommands();
    onClearKeepChatError?.();
    setPendingSwitch(null);
    setArmedSwitch(next);
  };
  const cancelSwitch = (): void => {
    setPendingSwitch(null);
    setArmedSwitch(null);
    setPickedHarnessId(activeHarnessId);
    setModelId(activeModelId);
    syncedHarnessRef.current = activeHarnessId;
    syncedModelRef.current = activeModelId;
    onModelChange?.(activeModelId);
    onSelectionChange?.(activeHarnessId, activeModelId);
    onClearCommands();
    onClearKeepChatError?.();
  };
  const applyKeepChatSwitch = (nextHarnessId: string, nextModelId: string | null): void => {
    setPickedTerminalAgent(null);
    setPickedHarnessId(nextHarnessId);
    syncedHarnessRef.current = nextHarnessId;
    setModelId(nextModelId);
    syncedModelRef.current = nextModelId;
    onSelectionChange?.(nextHarnessId, nextModelId);
    onClearCommands();
    onClearKeepChatError?.();
    setPendingSwitch(null);
    setArmedSwitch(null);
    destination?.onSelectConversation();
  };

  return {
    applyKeepChatSwitch,
    cancelSwitch,
    chooseHarness,
    chooseModel,
    chooseTerminalAgent,
    confirmSwitch,
    keepThisChat: cancelSwitch,
  };
}
