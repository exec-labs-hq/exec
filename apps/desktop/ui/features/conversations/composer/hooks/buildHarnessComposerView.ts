import type { FormEvent } from 'react';

import { WORK_MODES } from '../model/contracts.js';
import { composerFormClassName, composerNotice, composerPlaceholder } from '../model/form-class.js';
import type { BuildHarnessComposerViewInput } from './buildHarnessComposerViewTypes.js';
/** Shapes the controller's state owners into leaf component props. */
export function buildHarnessComposerView(input: BuildHarnessComposerViewInput) {
  const {
    props, layout, compact, homeWorkMode, attachments, text, hasPrompt, disabled, submitting,
    attachmentInput, commands, mentionPalette, presentation, target, interrupt, tools, swarm,
    workspaceSelector, pickerDestination, selectedRepository, selectedRepositoryId,
    filteredRepositories, showWorkModeSelector, handleInputKeyDown, submit, onRetry,
    onDismissError, visibleSendError, homeBotSelected, pinnedHostId, offlineHostNotice,
  } = input;
  const scopedTarget = props.documentTarget;
  const contextItems = props.contextItems ?? [];
  return {
    attachments: {
      attachments, contextItems, layout, onRemove: attachmentInput.remove,
      onContextCleared: props.onContextCleared, onRemoveContextItem: props.onRemoveContextItem,
    },
    commandPalette: commands.showCommandPalette ? {
      commandIndex: commands.commandIndex, commands: commands.commands, commandsLoading: commands.commandsLoading,
      harnessName: target.harness?.displayName ?? null, isPassThroughMode: commands.isPassThroughMode,
      onCommandIndexChange: commands.setCommandIndex, onSelectCommand: commands.selectCommand, visibleCommands: commands.visibleCommands,
    } : null,
    dropOverlay: { active: attachmentInput.dragOver },
    mentionPalette,
    form: {
      className: composerFormClassName({
        layout, compact, expanded: presentation.controlsExpanded, dragOver: attachmentInput.dragOver,
      }),
      onBlur: presentation.onBlur, onDragLeave: attachmentInput.handleDragLeave, onDragOver: attachmentInput.handleDragOver,
      onDrop: attachmentInput.handleDrop, onFocusCapture: presentation.expand, onPointerDownCapture: presentation.expand,
      onSubmit: (event: FormEvent<HTMLFormElement>) => void submit(event), ref: presentation.composerRef,
    },
    input: {
      activeConversationId: props.activeConversationId, controlsExpanded: presentation.controlsExpanded, compact,
      disabled, hasPrompt, hasTerminalDestination: target.terminalDestination !== null,
      harnessName: target.harness?.displayName ?? null, inputRef: presentation.inputRef,
      isStopping: interrupt.isStopping, isWorking: props.isWorking || scopedTarget?.onStop !== undefined, layout,
      voice: props.voice ? {
        ...props.voice,
        onToggle: !props.voice.live && props.voice.onStartWithSession
          ? () => props.voice?.onStartWithSession?.(commands.ensureSession) : props.voice.onToggle,
      } : undefined,
      onInterrupt: interrupt.requestInterrupt,
      ...(scopedTarget?.onStop ? { onStopDocument: scopedTarget.onStop } : {}),
      onKeyDown: handleInputKeyDown, onPaste: attachmentInput.handlePaste, onTextChange: attachmentInput.handleTextChange,
      placeholder: composerPlaceholder(props.documentTarget, props.placeholder),
      preparing: commands.preparing, submitting,
      terminalAgentName: target.terminalAgent?.name ?? null, terminalDestinationTitle: target.terminalDestination?.title ?? null, text,
    },
    tools: scopedTarget ? null : tools,
    notice: composerNotice(presentation.homeNotice, target.terminalAgent?.name),
    selector: {
      aimedTerminalAgent: target.aimedTerminalAgent, destination: pickerDestination, harnessId: target.harnessId, homeWorkMode,
      inventory: target.inventory, inventoryLoading: target.inventoryStatus === 'loading',
      engineChangeDisabled: target.engineChangeDisabled || (target.nativeDefault && commands.preparing), nativeDefault: target.nativeDefault,
      layout, models: target.models, modelsLoadError: target.modelsLoadError, modelsLoadFailed: target.modelsLoadFailed,
      modelsLoading: target.modelsLoading, onDestinationOpeningChange: presentation.setConversationOpening,
      onHarnessChange: target.chooseHarness, onModelChange: target.chooseModel, onOpenAgentSettings: props.onOpenAgentSettings,
      onPickerChange: presentation.setPicker, onRepositoryChange: props.onRepositoryChange,
      onRepositorySearchChange: presentation.setRepositorySearch,
      onRetryModels: () => { if (target.harnessId) target.loadModels(target.harnessId, true); },
      onTerminalAgentChange: target.chooseTerminalAgent, onWorkModeChange: presentation.chooseHomeWorkMode,
      picker: presentation.picker, repositoryOptions: filteredRepositories, repositorySearch: presentation.repositorySearch,
      selectedModel: target.selectedModel, selectorAccessory: props.selectorAccessory, workspaceSelector,
      onDisableSwarm: scopedTarget ? undefined : tools.disableSwarm, swarmDisabledReason: swarm?.disabledReason,
      selectedRepository, selectedRepositoryId, selectorRef: presentation.selectorRef,
      showRepositorySelector: layout === 'home' && !!props.onRepositoryChange,
      hideEngine: homeBotSelected,
      showWorkModeSelector: showWorkModeSelector && selectedRepositoryId !== null,
      terminalAgents: scopedTarget ? [] : target.offeredTerminalAgents, workModes: WORK_MODES,
      pinnedHostId, selectedHostId: props.selectedHostId, onHostChange: props.onHostChange,
    },
    statusStrip: {
      armedSwitch: scopedTarget ? null : target.armedSwitch,
      canKeepChatInPlace: target.canKeepChatInPlace,
      keepChatPending: target.keepChatPending,
      layout,
      onCancelSwitch: target.cancelSwitch,
      onConfirmSwitch: target.confirmSwitch,
      onDismissError,
      onKeepThisChat: target.keepThisChat,
      onRetry,
      pendingSwitch: scopedTarget ? null : target.pendingSwitch,
      offlineHostNotice,
      sendError: interrupt.failure
        ? { message: interrupt.failure, text: '', title: 'Could not stop the task' }
        : target.engineError ?? visibleSendError ?? tools.swarmError,
    },
  };
}
