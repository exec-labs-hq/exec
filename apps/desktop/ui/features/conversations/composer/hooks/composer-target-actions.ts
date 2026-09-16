import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type {
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';
import { defaultModel } from '../model/selection.js';

export interface ComposerTargetSwitch {
  readonly harnessId: string | null;
  readonly modelId: string | null;
  readonly label: string;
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
  onModelChange?: (modelId: string | null) => void;
  onSelectionChange?: (harnessId: string | null, modelId: string | null) => void;
  pendingSwitch: ComposerTargetSwitch | null;
  setArmedSwitch: SwitchSetter;
  setModelId: StringSetter;
  setPendingSwitch: SwitchSetter;
  setPickedHarnessId: StringSetter;
  setPickedTerminalAgentId: StringSetter;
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
  onModelChange,
  onSelectionChange,
  pendingSwitch,
  setArmedSwitch,
  setModelId,
  setPendingSwitch,
  setPickedHarnessId,
  setPickedTerminalAgentId,
  syncedHarnessRef,
  syncedModelRef,
}: ComposerTargetActionOptions) {
  const chooseHarness = (nextHarnessId: string): void => {
    const next = inventory.find((item) => item.harnessId === nextHarnessId) ?? null;
    if (!next) return;
    dismissPicker();
    if (nextHarnessId === currentHarnessId && !currentTerminalAgent) return;
    if (boundConversation) {
      setPendingSwitch({ harnessId: nextHarnessId, modelId: defaultModel(next), label: next.displayName });
      return;
    }
    setPickedTerminalAgentId(null);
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
      setPickedTerminalAgentId(null);
      destination?.onSelectTerminalTab(running.tabId);
    } else {
      setPickedTerminalAgentId(agent.id);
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
      setPickedTerminalAgentId(null);
      setPickedHarnessId(next.harnessId);
      syncedHarnessRef.current = next.harnessId;
      destination?.onSelectConversation();
    }
    setModelId(next.modelId);
    syncedModelRef.current = next.modelId;
    onModelChange?.(next.modelId);
    onSelectionChange?.(next.harnessId ?? currentHarnessId, next.modelId);
    onClearCommands();
    setPendingSwitch(null);
    setArmedSwitch(next);
  };
  const continueThisChat = (): void => {
    if (pendingSwitch?.modelId && (!pendingSwitch.harnessId || pendingSwitch.harnessId === activeHarnessId)) {
      setModelId(pendingSwitch.modelId);
      onModelChange?.(pendingSwitch.modelId);
      onSelectionChange?.(activeHarnessId, pendingSwitch.modelId);
    } else {
      setPickedHarnessId(activeHarnessId);
      setModelId(activeModelId);
    }
    setPendingSwitch(null);
    setArmedSwitch(null);
    onClearCommands();
  };
  const keepThisChat = (): void => {
    setPendingSwitch(null);
    setArmedSwitch(null);
    setPickedHarnessId(activeHarnessId);
    setModelId(activeModelId);
    onModelChange?.(activeModelId);
    onSelectionChange?.(activeHarnessId, activeModelId);
    onClearCommands();
  };

  return { chooseHarness, chooseModel, chooseTerminalAgent, confirmSwitch, continueThisChat, keepThisChat };
}
