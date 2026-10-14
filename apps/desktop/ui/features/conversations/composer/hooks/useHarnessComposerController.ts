import { useRef, type FormEvent, type KeyboardEvent } from 'react';

import { showsPromptDestinationPicker } from '../model/prompt-destination.js';
import { useModelEffort } from '../runtime/useModelEffort.js';
import { WORK_MODES, type HarnessComposerProps, type HomeWorkMode } from '../model/contracts.js';
import { useComposerAttachmentInput } from './useComposerAttachmentInput.js';
import { useComposerCommands } from './useComposerCommands.js';
import { useComposerDraftState } from './useComposerDraftState.js';
import { useComposerExternalRequests } from './useComposerExternalRequests.js';
import { useComposerPresentationState } from './useComposerPresentationState.js';
import { useComposerSubmission } from './useComposerSubmission.js';
import { useComposerSubmissionState } from './useComposerSubmissionState.js';
import { useComposerTarget } from './useComposerTarget.js';
import { useInterruptIntent } from './useInterruptIntent.js';
import { useComposerDraftRequest } from './useComposerDraftRequest.js';
/** Composes the existing Composer state owners and exposes ready-to-render leaf props. */
export function useHarnessComposerController(props: HarnessComposerProps) {
  const layout = props.layout ?? 'docked';
  const homeWorkMode = props.homeWorkMode ?? 'plan';
  const repositories = props.repositoryOptions ?? [];
  const selectedRepositoryId = props.selectedRepositoryId ?? null;
  const contextItems = props.contextItems ?? [];
  const terminalAgents = props.terminalAgents ?? [];
  const captureMode = props.onCapture !== undefined && selectedRepositoryId !== null;
  const documentTarget = props.documentTarget ?? null;
  const { attachments, clearDraft, setAttachments, setText, text } = useComposerDraftState({
    initialPastedTextAttachments: props.initialPastedTextAttachments ?? [],
    initialText: props.initialText,
    onInitialPastedTextAttachmentsApplied: props.onInitialPastedTextAttachmentsApplied,
    onInitialTextApplied: props.onInitialTextApplied,
  });
  useComposerDraftRequest({
    request: props.draftRequest, onHandled: props.onDraftRequestHandled,
    scopedTabId: documentTarget?.tabId ?? props.draftContextId ?? null, text, setText,
  });
  const { sendError, setSendError, setSubmitting, submitting } = useComposerSubmissionState();
  const interrupt = useInterruptIntent({
    activeConversationId: props.activeConversationId,
    isWorking: props.isWorking,
    onInterrupt: props.onInterrupt,
  });
  const presentation = useComposerPresentationState({ focusRequest: props.focusRequest, isWorking: props.isWorking, text });
  const clearCommandsRef = useRef<() => void>(() => {});
  const target = useComposerTarget({
    activeConversationId: props.activeConversationId,
    activeHarnessId: props.activeHarnessId,
    activeModelId: props.activeModelId,
    documentTarget: documentTarget !== null,
    destination: props.destination,
    dismissPicker: () => presentation.setPicker(null),
    layout,
    onClearCommands: () => clearCommandsRef.current(),
    onLoadModels: props.onLoadModels,
    onModelChange: props.onModelChange,
    onSelectionChange: props.onSelectionChange,
    onTerminalAgentChange: props.onTerminalAgentChange,
    releaseTerminalAgent: captureMode && homeWorkMode === 'plan',
    selectedRepositoryId,
    terminalAgents,
  });
  const commands = useComposerCommands({
    activeConversationId: props.activeConversationId,
    captureMode: captureMode || documentTarget !== null,
    harness: target.harness,
    harnessId: target.harnessId,
    isUnavailable: props.isUnavailable,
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
  const chooseHomeWorkMode = (nextMode: HomeWorkMode): void => {
    props.onHomeWorkModeChange?.(nextMode);
    presentation.setHomeNotice(nextMode === 'free-flow' ? 'free-flow' : null);
    presentation.setPicker(null);
  };
  const attachmentInput = useComposerAttachmentInput({
    attachments,
    composerRef: presentation.composerRef,
    expand: presentation.expand,
    onClearSendError: () => setSendError(null),
    onTextChanged: commands.onTextChanged,
    setAttachments,
    setText,
  });
  const hasPrompt = text.trim().length > 0 || attachments.length > 0;
  const disabled = props.isSubmitDisabled === true || submitting || commands.preparing || presentation.conversationOpening
    || (props.isUnavailable && !target.terminalDestination)
    || documentTarget?.busy === true
    || (!target.harnessId && !target.terminalAgent && !target.terminalDestination);
  const selectedRepository = repositories.find((repository) => repository.id === selectedRepositoryId) ?? null;
  const filteredRepositories = repositories.filter((repository) => repository.name.toLowerCase().includes(presentation.repositorySearch.trim().toLowerCase()));
  const showWorkModeSelector = layout === 'home' && !!props.onCapture && !!props.onHomeWorkModeChange;
  const pickerDestination = layout === 'docked' && !target.terminalAgent && showsPromptDestinationPicker(props.destination) ? props.destination : null;
  const terminalRequiresRepository = showWorkModeSelector && target.terminalAgent !== null && selectedRepositoryId === null;
  const { sendComposer, submit } = useComposerSubmission({
    attachments,
    captureMode,
    clearDraft,
    clearPendingSwitch: target.clearPendingSwitch,
    commands: commands.commands,
    contextItems,
    ensureSession: commands.ensureSession,
    harnessId: target.harnessId,
    documentTarget,
    modelId: target.selectedModel,
    modelLabel: target.models.find((model) => model.id === target.selectedModel)?.displayName,
    agentLabel: target.harness?.displayName,
    hasPendingSwitch: target.pendingSwitch !== null,
    homeWorkMode,
    isPassThroughMode: commands.isPassThroughMode,
    isSubmitDisabled: props.isSubmitDisabled === true,
    isUnavailable: props.isUnavailable,
    onCapture: props.onCapture,
    onContextConsumed: props.onContextConsumed,
    onInvokeCommand: props.onInvokeCommand,
    onSubmitText: props.onSubmitText,
    onSubmitToTerminalAgent: props.onSubmitToTerminalAgent,
    onSubmitToTerminalTab: props.onSubmitToTerminalTab,
    selectedEffort,
    setHomeNotice: presentation.setHomeNotice,
    setSendError,
    setSubmitting,
    submitting,
    terminalAgent: target.terminalAgent,
    terminalDestination: target.terminalDestination,
    terminalRequiresRepository,
    text,
  });
  useComposerExternalRequests({
    activeConversationId: props.activeConversationId,
    captureMode,
    disabled,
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
  const handleInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (commands.handleCommandKeyDown(event)) return;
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
  const formClassName = 'relative flex w-full min-w-0 flex-col overflow-visible transition-[border-color,box-shadow,padding] duration-(--duration-medium) ease-emphasized ' +
    (presentation.controlsExpanded ? '' : 'pb-4 ') +
    (attachmentInput.dragOver ? 'ring-1 ring-primary/20 ' : '') +
    (layout === 'home'
      ? 'rounded-card border bg-card pl-4 pr-1 shadow-home-composer focus-within:shadow-home-composer-focus ' + (presentation.focusCallout || attachmentInput.dragOver ? 'border-primary' : 'border-border-strong focus-within:border-border-strong')
      : 'rounded-t-dock border border-b-0 border-border-strong bg-card/90 shadow-inset-hairline backdrop-blur-xl focus-within:border-border-strong');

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
    form: {
      className: formClassName,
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
      isWorking: props.isWorking || documentTarget?.onStop !== undefined,
      layout,
      onEnterVoice: props.onEnterVoice,
      onInterrupt: interrupt.requestInterrupt,
      ...(documentTarget?.onStop ? { onStopDocument: documentTarget.onStop } : {}),
      onKeyDown: handleInputKeyDown,
      onPaste: attachmentInput.handlePaste,
      onTextChange: attachmentInput.handleTextChange,
      placeholder: documentTarget ? `Ask an agent to edit ${documentTarget.title}...` : props.placeholder,
      preparing: commands.preparing,
      submitting,
      terminalAgentName: target.terminalAgent?.name ?? null,
      terminalDestinationTitle: target.terminalDestination?.title ?? null,
      text,
    },
    notice: presentation.homeNotice === 'free-flow'
      ? 'Free-flow starts work immediately. Plan mode asks your selected agent for a short plan first.'
      : presentation.homeNotice
        ? `Choose a repository for ${target.terminalAgent?.name ?? 'this agent'} to work in.`
        : null,
    selector: {
      aimedTerminalAgent: target.aimedTerminalAgent,
      destination: pickerDestination,
      harnessId: target.harnessId,
      homeWorkMode,
      inventory: target.inventory,
      inventoryLoading: target.inventoryStatus === 'loading',
      layout,
      models: target.models,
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
      onWorkModeChange: chooseHomeWorkMode,
      picker: presentation.picker,
      repositoryOptions: filteredRepositories,
      repositorySearch: presentation.repositorySearch,
      selectedModel: target.selectedModel,
      selectedRepository,
      selectedRepositoryId,
      selectorRef: presentation.selectorRef,
      showRepositorySelector: layout === 'home' && !!props.onRepositoryChange,
      showWorkModeSelector: showWorkModeSelector && selectedRepositoryId !== null,
      terminalAgents: documentTarget ? [] : target.offeredTerminalAgents,
      workModes: WORK_MODES,
    },
    statusStrip: {
      armedSwitch: documentTarget ? null : target.armedSwitch,
      layout,
      onConfirmSwitch: target.confirmSwitch,
      onContinueThisChat: target.continueThisChat,
      onDismissError: () => {
        setSendError(null);
        interrupt.clearFailure();
      },
      onKeepThisChat: target.keepThisChat,
      onRetry: sendComposer,
      pendingSwitch: documentTarget ? null : target.pendingSwitch,
      sendError: interrupt.failure
        ? { message: interrupt.failure, text: '', title: 'Could not stop the task' }
        : sendError,
    },
  };
}
