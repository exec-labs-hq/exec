import { useRef, type FormEvent, type KeyboardEvent } from 'react';
import { showsPromptDestinationPicker } from '../model/prompt-destination.js';
import { useModelEffort } from '../runtime/useModelEffort.js';
import { WORK_MODES, type HarnessComposerProps } from '../model/contracts.js';
import { useComposerAttachmentInput } from './useComposerAttachmentInput.js';
import { composerFormClassName, composerNotice, composerPlaceholder } from '../model/form-class.js';
import { useComposerCommands } from './useComposerCommands.js';
import { useComposerDraftState, useComposerWorkspaceSelector } from './useComposerDraftState.js';
import { useComposerMentions } from './useComposerMentions.js';
import { useComposerDraftRequest } from './useComposerDraftRequest.js';
import { useComposerExternalRequests } from './useComposerExternalRequests.js';
import { useComposerPresentationState } from './useComposerPresentationState.js';
import { useComposerSubmission } from './useComposerSubmission.js';
import { useComposerSubmissionState } from './useComposerSubmissionState.js';
import { useComposerTools } from './useComposerTools.js';
import { useComposerTarget } from './useComposerTarget.js';
import { useInterruptIntent } from './useInterruptIntent.js';
import { useSwarmAvailability } from '../../../orchestration/public.js';
/** Composes the existing Composer state owners and exposes ready-to-render leaf props. */
export function useHarnessComposerController(props: HarnessComposerProps) {
  const { layout = 'docked', homeWorkMode = 'plan', onCaptureBot } = props;
  const repositories = props.repositoryOptions ?? [];
  const selectedRepositoryId = props.selectedRepositoryId ?? null;
  const contextItems = props.contextItems ?? [];
  const homeBotSelected = onCaptureBot !== undefined;
  const captureMode = homeBotSelected || (props.onCapture !== undefined && selectedRepositoryId !== null);
  const scopedTarget = props.documentTarget;
  const { attachments, clearDraft, clearDraftIfUnchanged, setAttachments, setText, text } = useComposerDraftState({
    initialPastedTextAttachments: props.initialPastedTextAttachments ?? [],
    initialText: props.initialText,
    onInitialPastedTextAttachmentsApplied: props.onInitialPastedTextAttachmentsApplied,
    onInitialTextApplied: props.onInitialTextApplied,
  });
  const { sendError, setSendError, setSubmitting, submitting } = useComposerSubmissionState();
  const interrupt = useInterruptIntent({
    activeConversationId: props.activeConversationId, isWorking: props.isWorking, onInterrupt: props.onInterrupt,
  });
  const presentation = useComposerPresentationState({ focusRequest: props.focusRequest, isWorking: props.isWorking, text,
    onHomeWorkModeChange: props.onHomeWorkModeChange });
  const clearCommandsRef = useRef<() => void>(() => {});
  const target = useComposerTarget({
    activeConversationId: props.activeConversationId,
    activeHarnessId: props.activeHarnessId,
    activeModelId: props.activeModelId,
    documentTarget: props.documentTarget != null,
    destination: props.destination,
    dismissPicker: () => presentation.setPicker(null),
    layout,
    onClearCommands: () => clearCommandsRef.current(),
    onLoadModels: props.onLoadModels,
    onModelChange: props.onModelChange,
    engineChange: props.onEngineChange && !props.documentTarget ? {
      apply: props.onEngineChange, scope: props.engineChangeScope, blocked: props.isWorking || props.isUnavailable || submitting,
    } : undefined,
    onSelectionChange: props.onSelectionChange,
    onTerminalAgentChange: props.onTerminalAgentChange,
    releaseTerminalAgent: captureMode && homeWorkMode === 'plan',
    selectedRepositoryId,
    terminalAgents: props.terminalAgents ?? [],
  });
  const commands = useComposerCommands({
    activeConversationId: props.activeConversationId,
    captureMode: captureMode || scopedTarget != null,
    harness: target.harness,
    harnessId: target.harnessId,
    isUnavailable: props.isUnavailable || target.engineChanging,
    modelId: target.modelId,
    onEnsureSession: props.onEnsureSession,
    recordPreparedSession: target.recordPreparedSession,
    selectedModel: target.selectedModel,
    setText,
    terminalAgent: target.terminalAgent,
    text,
  });
  clearCommandsRef.current = commands.clearCommands;
  const { effort: selectedEffort } = useModelEffort(target.models.find((model) => model.id === target.selectedModel) ?? null);
  const attachmentInput = useComposerAttachmentInput({
    attachments,
    composerRef: presentation.composerRef,
    expand: presentation.expand,
    onClearSendError: () => setSendError(null),
    onTextChanged: commands.onTextChanged,
    setAttachments,
    setText,
  });
  // Inventory's supportsLoops is enriched natively from supports_exec_mcp.
  const agentReason = target.aimedTerminalAgent ? 'Swarm is unavailable for Terminal agents.'
    : captureMode && homeWorkMode !== 'free-flow' ? 'Swarm is available in Free flow.'
      : !target.harness ? 'Choose an agent to use Swarm.'
        : !target.harness.supportsLoops ? 'This agent cannot use Exec tools.' : null;
  const availability = useSwarmAvailability(!scopedTarget && !!props.swarm, agentReason);
  const swarm = scopedTarget || !props.swarm ? undefined : {
    ...props.swarm, disabledReason: props.swarm.disabledReason ?? availability.disabledReason,
    refreshAvailability: () => { props.swarm?.refreshAvailability?.(); availability.refreshAvailability(); },
  };
  const tools = useComposerTools({ addPaths: attachmentInput.addPaths, swarm, onError: setSendError });
  const hasPrompt = text.trim().length > 0 || attachments.length > 0;
  const unavailableTerminal = target.terminalUnavailable && !homeBotSelected;
  const disabled = props.isSubmitDisabled === true || unavailableTerminal || target.engineChanging || submitting || commands.preparing || presentation.conversationOpening
    || (props.isUnavailable && !target.terminalDestination)
    || scopedTarget?.busy === true
    || (!homeBotSelected && !target.harnessId && !target.terminalAgent && !target.terminalDestination);
  const selectedRepository = repositories.find((repository) => repository.id === selectedRepositoryId) ?? null;
  const filteredRepositories = repositories.filter((repository) => repository.name.toLowerCase().includes(presentation.repositorySearch.trim().toLowerCase()));
  const showWorkModeSelector = layout === 'home' && !!props.onCapture && !!props.onHomeWorkModeChange;
  const pickerDestination = layout === 'docked' && !target.terminalAgent && showsPromptDestinationPicker(props.destination) ? props.destination : null;
  const terminalRequiresRepository = showWorkModeSelector && target.terminalAgent !== null && selectedRepositoryId === null;
  const { sendComposer, submit } = useComposerSubmission({
    attachments,
    captureMode,
    clearDraft: homeBotSelected ? clearDraftIfUnchanged : clearDraft,
    clearPendingSwitch: target.clearPendingSwitch,
    commands: commands.commands,
    contextItems,
    ensureSession: commands.ensureSession,
    harnessId: target.harnessId,
    documentTarget: props.documentTarget,
    modelId: target.selectedModel,
    modelLabel: target.models.find((model) => model.id === target.selectedModel)?.displayName,
    agentLabel: target.harness?.displayName,
    hasPendingSwitch: target.pendingSwitch !== null,
    homeWorkMode,
    isPassThroughMode: commands.isPassThroughMode,
    isSubmitDisabled: props.isSubmitDisabled === true || unavailableTerminal || target.engineChanging,
    isUnavailable: props.isUnavailable,
    onCapture: props.onCapture, onCaptureBot,
    onContextConsumed: props.onContextConsumed,
    onInvokeCommand: props.onInvokeCommand,
    onSubmitText: props.onSubmitText,
    applySwarm: swarm?.applyToSession,
    swarmEnabled: swarm?.enabled,
    acceptSwarm: swarm?.onSessionAccepted,
    onSubmitToTerminalAgent: props.onSubmitToTerminalAgent,
    onSubmitToTerminalTab: props.onSubmitToTerminalTab,
    selectedEffort,
    setHomeNotice: presentation.setHomeNotice,
    sendError, setSendError,
    setSubmitting,
    submitting,
    terminalAgent: target.terminalAgent,
    terminalDestination: target.terminalDestination,
    terminalRequiresRepository,
    text,
  });
  useComposerDraftRequest({
    request: props.draftRequest, onHandled: props.onDraftRequestHandled,
    onSubmit: disabled || props.isWorking || captureMode ? undefined : draft => { void sendComposer(draft.text, draft.attachments ?? []); },
    scopedTabId: scopedTarget?.tabId ?? props.canvasContextTabId ?? props.draftContextId ?? null, text, setText, setAttachments,
  });
  useComposerExternalRequests({
    activeConversationId: props.activeConversationId,
    captureMode,
    disabled,
    hasDraft: hasPrompt || contextItems.length > 0,
    inputRef: presentation.inputRef,
    isWorking: props.isWorking,
    onSendFailureHandled: props.onSendFailureHandled,
    onSubmitRequestHandled: props.onSubmitRequestHandled,
    sendComposer,
    sendFailure: props.sendFailure ?? null,
    setSendError,
    setText,
    submitRequest: props.submitRequest ?? null,
  });
  const mentions = useComposerMentions({
    source: props.mentionSource, enabled: !target.terminalAgent && !commands.showCommandPalette,
    text, setText, inputRef: presentation.inputRef,
  });
  const handleInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (commands.handleCommandKeyDown(event) || mentions.handleKeyDown(event)) return;
    if (event.key === 'Escape' && commands.showCommandPalette) {
      event.preventDefault();
      setText('');
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };
  return {
    attachments: {
      attachments,
      contextItems,
      layout,
      onRemove: attachmentInput.remove,
      onContextCleared: props.onContextCleared,
      onRemoveContextItem: props.onRemoveContextItem,
    },
    commandPalette: commands.showCommandPalette ? {
      commandIndex: commands.commandIndex,
      commands: commands.commands,
      commandsLoading: commands.commandsLoading,
      harnessName: target.harness?.displayName ?? null,
      isPassThroughMode: commands.isPassThroughMode,
      onCommandIndexChange: commands.setCommandIndex,
      onSelectCommand: commands.selectCommand,
      visibleCommands: commands.visibleCommands,
    } : null,
    dropOverlay: { active: attachmentInput.dragOver },
    mentionPalette: mentions.palette,
    form: {
      className: composerFormClassName({
        layout, expanded: presentation.controlsExpanded, dragOver: attachmentInput.dragOver, focusCallout: presentation.focusCallout,
      }),
      onBlur: presentation.onBlur,
      onDragLeave: attachmentInput.handleDragLeave,
      onDragOver: attachmentInput.handleDragOver,
      onDrop: attachmentInput.handleDrop,
      onFocusCapture: presentation.expand,
      onPointerDownCapture: presentation.expand,
      onSubmit: (event: FormEvent<HTMLFormElement>) => void submit(event),
      ref: presentation.composerRef,
    },
    input: {
      activeConversationId: props.activeConversationId,
      controlsExpanded: presentation.controlsExpanded,
      disabled,
      hasPrompt,
      hasTerminalDestination: target.terminalDestination !== null,
      harnessName: target.harness?.displayName ?? null,
      inputRef: presentation.inputRef,
      isStopping: interrupt.isStopping,
      isWorking: props.isWorking || scopedTarget?.onStop !== undefined,
      layout,
      voice: props.voice,
      onInterrupt: interrupt.requestInterrupt,
      ...(scopedTarget?.onStop ? { onStopDocument: scopedTarget.onStop } : {}),
      onKeyDown: handleInputKeyDown,
      onPaste: attachmentInput.handlePaste,
      onTextChange: attachmentInput.handleTextChange,
      placeholder: composerPlaceholder(props.documentTarget, props.placeholder),
      preparing: commands.preparing,
      submitting,
      terminalAgentName: target.terminalAgent?.name ?? null,
      terminalDestinationTitle: target.terminalDestination?.title ?? null,
      text,
    },
    tools: scopedTarget ? null : tools,
    notice: composerNotice(presentation.homeNotice, target.terminalAgent?.name),
    selector: {
      aimedTerminalAgent: target.aimedTerminalAgent,
      destination: pickerDestination,
      harnessId: target.harnessId,
      homeWorkMode,
      inventory: target.inventory,
      inventoryLoading: target.inventoryStatus === 'loading',
      engineChangeDisabled: target.engineChangeDisabled || (target.nativeDefault && commands.preparing), nativeDefault: target.nativeDefault,
      layout,
      models: target.models,
      modelsLoadError: target.modelsLoadError,
      modelsLoadFailed: target.modelsLoadFailed,
      modelsLoading: target.modelsLoading,
      onDestinationOpeningChange: presentation.setConversationOpening,
      onHarnessChange: target.chooseHarness,
      onModelChange: target.chooseModel,
      onOpenAgentSettings: props.onOpenAgentSettings,
      onPickerChange: presentation.setPicker,
      onRepositoryChange: props.onRepositoryChange,
      onRepositorySearchChange: presentation.setRepositorySearch,
      onRetryModels: () => { if (target.harnessId) target.loadModels(target.harnessId, true); },
      onTerminalAgentChange: target.chooseTerminalAgent,
      onWorkModeChange: presentation.chooseHomeWorkMode,
      picker: presentation.picker,
      repositoryOptions: filteredRepositories,
      repositorySearch: presentation.repositorySearch,
      selectedModel: target.selectedModel,
      selectorAccessory: props.selectorAccessory,
      workspaceSelector: useComposerWorkspaceSelector(props.workspaceSelector, { text, attachments }, target.harnessId ? { harnessId: target.harnessId, modelId: target.selectedModel } : null),
      onDisableSwarm: scopedTarget ? undefined : tools.disableSwarm,
      swarmDisabledReason: swarm?.disabledReason,
      selectedRepository,
      selectedRepositoryId,
      selectorRef: presentation.selectorRef,
      showRepositorySelector: layout === 'home' && !!props.onRepositoryChange,
      hideEngine: homeBotSelected,
      showWorkModeSelector: showWorkModeSelector && selectedRepositoryId !== null,
      terminalAgents: scopedTarget ? [] : target.offeredTerminalAgents,
      workModes: WORK_MODES,
    },
    statusStrip: {
      armedSwitch: scopedTarget ? null : target.armedSwitch,
      layout,
      onConfirmSwitch: target.confirmSwitch,
      onDismissError: () => {
        setSendError(null);
        target.clearEngineError();
        tools.dismissSwarmError();
        interrupt.clearFailure();
      },
      onKeepThisChat: target.keepThisChat,
      onRetry: sendComposer,
      pendingSwitch: scopedTarget ? null : target.pendingSwitch,
      sendError: interrupt.failure
        ? { message: interrupt.failure, text: '', title: 'Could not stop the task' }
        : target.engineError ?? sendError ?? tools.swarmError,
    },
  };
}
