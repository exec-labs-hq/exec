import { useRef } from 'react';

import type { HarnessComposerProps } from '../model/contracts.js';
import { resolveEffectiveModel } from '../model/model-effort.js';
import { showsPromptDestinationPicker } from '../model/prompt-destination.js';
import { matchesAttemptTarget } from '../model/target-fence.js';
import { useModelEffort } from '../runtime/useModelEffort.js';
import { buildHarnessComposerView } from './buildHarnessComposerView.js';
import { resolveComposerPinnedHostId } from '../model/host-pin.js';
import { usePinnedRemoteHost } from './usePinnedRemoteHost.js';
import { useComposerAttachmentInput } from './useComposerAttachmentInput.js';
import { useComposerAttemptFence, useComposerAuxiliaryWiring, useComposerSwarmPort } from './useComposerAttemptFence.js';
import { useComposerCommands } from './useComposerCommands.js';
import { useComposerDraftState, useComposerWorkspaceSelector } from './useComposerDraftState.js';
import { useComposerPresentationState } from './useComposerPresentationState.js';
import { useComposerSubmission } from './useComposerSubmission.js';
import { useComposerSubmissionState } from './useComposerSubmissionState.js';
import { useComposerTarget } from './useComposerTarget.js';
import { useComposerTools } from './useComposerTools.js';
import { useInterruptIntent } from './useInterruptIntent.js';

/** Composes the existing Composer state owners and exposes ready-to-render leaf props. */
export function useHarnessComposerController(props: HarnessComposerProps) {
  const { layout = 'docked', homeWorkMode = 'plan', onCaptureBot } = props;
  const compact = props.density === 'compact';
  const repositories = props.repositoryOptions ?? [];
  const selectedRepositoryId = props.selectedRepositoryId ?? null;
  const contextItems = props.contextItems ?? [];
  const homeBotSelected = onCaptureBot !== undefined;
  const captureMode = homeBotSelected || (props.onCapture !== undefined && selectedRepositoryId !== null);
  const scopedTarget = props.documentTarget;
  const pinnedHostId = resolveComposerPinnedHostId(props);
  const { offlineMessage: offlineHostNotice } = usePinnedRemoteHost(pinnedHostId);
  const { attachments, clearDraft, clearDraftIfUnchanged, setAttachments, setText, text } = useComposerDraftState({
    initialPastedTextAttachments: props.initialPastedTextAttachments ?? [],
    initialText: props.initialText,
    onInitialPastedTextAttachmentsApplied: props.onInitialPastedTextAttachmentsApplied,
    onInitialTextApplied: props.onInitialTextApplied,
  });
  const {
    sendError, setSendError, setSubmitting, submitting: rawSubmitting, submittingTarget, setSubmittingTarget,
  } = useComposerSubmissionState();
  const interrupt = useInterruptIntent({
    activeConversationId: props.activeConversationId, isWorking: props.isWorking, onInterrupt: props.onInterrupt,
  });
  const presentation = useComposerPresentationState({
    focusRequest: props.focusRequest, isWorking: props.isWorking, text,
    onHomeWorkModeChange: props.onHomeWorkModeChange, persistentControls: compact,
  });
  const clearCommandsRef = useRef<() => void>(() => {});
  const target = useComposerTarget({
    activeConversationId: props.activeConversationId, activeHarnessId: props.activeHarnessId,
    activeModelId: props.activeModelId, documentTarget: props.documentTarget != null,
    destination: props.destination, dismissPicker: () => presentation.setPicker(null), layout,
    onClearCommands: () => clearCommandsRef.current(), onLoadModels: props.onLoadModels,
    onModelChange: props.onModelChange,
    engineChange: props.onEngineChange && !props.documentTarget ? {
      apply: props.onEngineChange, scope: props.engineChangeScope,
      blocked: props.isWorking || props.isUnavailable || rawSubmitting,
    } : undefined,
    onKeepChatEngineChange: props.documentTarget ? undefined : props.onKeepChatEngineChange,
    onSelectionChange: props.onSelectionChange, onTerminalAgentChange: props.onTerminalAgentChange,
    releaseTerminalAgent: captureMode && homeWorkMode === 'plan',
    selectedRepositoryId, terminalAgents: props.terminalAgents ?? [],
  });
  const { currentTarget, currentTargetRef, isTargetCurrent, submitting, visibleSendError } = useComposerAttemptFence({
    layout, props, terminalTabId: target.terminalDestination?.tabId ?? null,
    rawSubmitting, submittingTarget, sendError,
  });
  const commands = useComposerCommands({
    activeConversationId: props.activeConversationId, captureMode: captureMode || scopedTarget != null,
    harness: target.harness, harnessId: target.harnessId,
    isUnavailable: props.isUnavailable || target.engineChanging, modelId: target.modelId,
    onEnsureSession: props.onEnsureSession, recordPreparedSession: target.recordPreparedSession,
    selectedModel: target.selectedModel, setText, terminalAgent: target.terminalAgent, text,
  });
  clearCommandsRef.current = commands.clearCommands;
  const resolvedModel = resolveEffectiveModel(target.models, target.selectedModel);
  const { effort: selectedEffort } = useModelEffort(resolvedModel);
  const attachmentInput = useComposerAttachmentInput({
    attachments, composerRef: presentation.composerRef, expand: presentation.expand,
    onClearSendError: () => setSendError(null), onTextChanged: commands.onTextChanged,
    setAttachments, setText,
  });
  const swarm = useComposerSwarmPort({
    scopedTarget: Boolean(scopedTarget), swarmProp: props.swarm,
    aimedTerminalAgent: Boolean(target.aimedTerminalAgent), captureMode, homeWorkMode, harness: target.harness,
  });
  const tools = useComposerTools({ addPaths: attachmentInput.addPaths, swarm, onError: setSendError });
  const hasPrompt = text.trim().length > 0 || attachments.length > 0;
  const unavailableTerminal = target.terminalUnavailable && !homeBotSelected;
  const disabled = props.isSubmitDisabled === true || Boolean(offlineHostNotice) || unavailableTerminal || target.engineChanging || submitting || commands.preparing || presentation.conversationOpening
    || (props.isUnavailable && !target.terminalDestination)
    || scopedTarget?.busy === true
    || (!homeBotSelected && !target.harnessId && !target.terminalAgent && !target.terminalDestination);
  const selectedRepository = repositories.find((repository) => repository.id === selectedRepositoryId) ?? null;
  const filteredRepositories = repositories.filter((repository) =>
    repository.name.toLowerCase().includes(presentation.repositorySearch.trim().toLowerCase()));
  const showWorkModeSelector = layout === 'home' && !!props.onCapture && !!props.onHomeWorkModeChange;
  const pickerDestination = layout === 'docked' && !target.terminalAgent && showsPromptDestinationPicker(props.destination)
    ? props.destination
    : null;
  const terminalRequiresRepository = showWorkModeSelector && target.terminalAgent !== null && selectedRepositoryId === null;
  const { sendComposer, submit } = useComposerSubmission({
    attachments, captureMode, clearDraft: homeBotSelected ? clearDraftIfUnchanged : clearDraft,
    clearDraftIfUnchanged, clearPendingSwitch: target.clearPendingSwitch, commands: commands.commands,
    contextItems, ensureSession: commands.ensureSession, harnessId: target.harnessId,
    documentTarget: props.documentTarget, modelId: target.selectedModel, modelLabel: resolvedModel?.displayName,
    agentLabel: target.harness?.displayName, hasPendingSwitch: target.pendingSwitch !== null, homeWorkMode,
    isPassThroughMode: commands.isPassThroughMode,
    isSubmitDisabled: props.isSubmitDisabled === true || unavailableTerminal || target.engineChanging,
    isUnavailable: props.isUnavailable, onCapture: props.onCapture, onCaptureBot,
    onContextConsumed: props.onContextConsumed, onInvokeCommand: props.onInvokeCommand,
    onSubmitText: props.onSubmitText, applySwarm: swarm?.applyToSession, swarmEnabled: swarm?.enabled,
    acceptSwarm: swarm?.onSessionAccepted, onSubmitToTerminalAgent: props.onSubmitToTerminalAgent,
    onSubmitToTerminalTab: props.onSubmitToTerminalTab, selectedEffort, setHomeNotice: presentation.setHomeNotice,
    sendError, setSendError, setSubmitting, submitting, terminalAgent: target.terminalAgent,
    terminalDestination: target.terminalDestination, terminalRequiresRepository, text,
    attemptTarget: currentTarget, isTargetCurrent,
    onBeginAttempt: (attempt) => setSubmittingTarget(attempt),
    onEndAttempt: (attempt) => setSubmittingTarget((active) => (active === attempt ? null : active)),
  });
  const { mentionPalette, handleInputKeyDown } = useComposerAuxiliaryWiring({
    props, currentTarget, captureMode, disabled, hasDraft: hasPrompt || contextItems.length > 0,
    text, setText, setAttachments, sendError, setSendError, sendComposer, inputRef: presentation.inputRef,
    mentionsEnabled: !target.terminalAgent && !commands.showCommandPalette,
    showCommandPalette: commands.showCommandPalette, handleCommandKeyDown: commands.handleCommandKeyDown,
  });
  const workspaceSelector = useComposerWorkspaceSelector(
    props.workspaceSelector, { text, attachments },
    target.harnessId ? { harnessId: target.harnessId, modelId: target.selectedModel, effort: selectedEffort } : null,
  );
  return buildHarnessComposerView({
    props, layout, compact, homeWorkMode, attachments, text, hasPrompt, disabled, submitting,
    attachmentInput, commands, mentionPalette, presentation, target, interrupt, tools, swarm,
    workspaceSelector, pickerDestination, selectedRepository, selectedRepositoryId,
    filteredRepositories, showWorkModeSelector, handleInputKeyDown, submit, homeBotSelected,
    pinnedHostId, offlineHostNotice, visibleSendError,
    onRetry: async (retryText) => {
      if (sendError?.target && !matchesAttemptTarget(currentTargetRef.current, sendError.target)) {
        setSendError(null);
        return;
      }
      await sendComposer(retryText);
    },
    onDismissError: () => {
      setSendError(null);
      target.clearEngineError();
      tools.dismissSwarmError();
      interrupt.clearFailure();
    },
  });
}
