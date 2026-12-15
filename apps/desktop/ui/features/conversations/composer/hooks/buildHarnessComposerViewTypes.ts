import type { ClipboardEventHandler, DragEventHandler, FocusEventHandler, FormEvent, KeyboardEvent, RefObject } from 'react';

import type { HarnessCommand, HarnessInventoryItem, HarnessModel, SessionReadyResult } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import type { PromptAttachment } from '../attachments/public.js';
import type { ComposerSelectorAccessory, ComposerSwarmPort } from '../model/composer-ports.js';
import type { HarnessComposerProps, HomeWorkMode, RepositoryOption } from '../model/contracts.js';
import type { PromptDestinationOptions, PromptTerminalTabOption } from '../model/prompt-destination.js';
import type { ComposerTargetSwitch } from './composer-target-actions.js';
import type { ComposerMentionPaletteState } from './useComposerMentions.js';
import type { ComposerSendError } from './useComposerSubmissionState.js';
import type { ComposerToolsButtonProps, ComposerToolsPanelProps } from './useComposerTools.js';

export type ComposerPicker = 'accessory' | 'destination' | 'harness' | 'model' | 'repository' | null;

export interface AttachmentInputView {
  dragOver: boolean;
  remove: (id: string) => void;
  handleDragLeave: DragEventHandler<HTMLFormElement>;
  handleDragOver: DragEventHandler<HTMLFormElement>;
  handleDrop: DragEventHandler<HTMLFormElement>;
  handlePaste: ClipboardEventHandler<HTMLTextAreaElement>;
  handleTextChange: (text: string) => void;
}

export interface CommandsView {
  commandIndex: number;
  commands: HarnessCommand[];
  commandsLoading: boolean;
  ensureSession: () => Promise<SessionReadyResult | null>;
  isPassThroughMode: boolean;
  preparing: boolean;
  selectCommand: (command: HarnessCommand) => void;
  setCommandIndex: (index: number) => void;
  showCommandPalette: boolean;
  visibleCommands: HarnessCommand[];
}

export interface PresentationView {
  composerRef: RefObject<HTMLFormElement | null>;
  chooseHomeWorkMode: (mode: HomeWorkMode) => void;
  controlsExpanded: boolean;
  expand: () => void;
  homeNotice: 'free-flow' | 'terminal-repository-required' | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onBlur: FocusEventHandler<HTMLFormElement>;
  picker: ComposerPicker;
  repositorySearch: string;
  selectorRef: RefObject<HTMLDivElement | null>;
  setConversationOpening: (opening: boolean) => void;
  setPicker: (picker: ComposerPicker) => void;
  setRepositorySearch: (search: string) => void;
}

export interface TargetView {
  aimedTerminalAgent: TerminalPromptAgent | null;
  armedSwitch: ComposerTargetSwitch | null;
  canKeepChatInPlace: boolean;
  cancelSwitch: () => void;
  chooseHarness: (harnessId: string) => void;
  chooseModel: (modelId: string) => void;
  chooseTerminalAgent: (agent: TerminalPromptAgent) => void;
  confirmSwitch: (next: ComposerTargetSwitch) => void;
  engineChangeDisabled: boolean;
  engineError: ComposerSendError | null;
  harness: HarnessInventoryItem | null;
  harnessId: string | null;
  inventory: HarnessInventoryItem[];
  inventoryStatus: string;
  keepChatPending: boolean;
  keepThisChat: () => void;
  loadModels: (harnessId: string, force?: boolean) => void;
  models: HarnessModel[];
  modelsLoadError: string | null;
  modelsLoadFailed: boolean;
  modelsLoading: boolean;
  nativeDefault: boolean;
  offeredTerminalAgents: readonly TerminalPromptAgent[];
  pendingSwitch: ComposerTargetSwitch | null;
  selectedModel: string | null;
  terminalAgent: TerminalPromptAgent | null;
  terminalDestination: PromptTerminalTabOption | null;
}

export interface ToolsView {
  button: ComposerToolsButtonProps;
  panel: ComposerToolsPanelProps;
  disableSwarm: (() => void) | undefined;
  swarmError: ComposerSendError | null;
}

export interface BuildHarnessComposerViewInput {
  props: HarnessComposerProps;
  layout: 'home' | 'docked';
  compact: boolean;
  homeWorkMode: HomeWorkMode;
  attachments: PromptAttachment[];
  text: string;
  hasPrompt: boolean;
  disabled: boolean;
  submitting: boolean;
  attachmentInput: AttachmentInputView;
  commands: CommandsView;
  mentionPalette: ComposerMentionPaletteState | null;
  presentation: PresentationView;
  target: TargetView;
  interrupt: { failure: string | null; isStopping: boolean; requestInterrupt: (conversationId: string) => Promise<void> };
  tools: ToolsView;
  swarm: ComposerSwarmPort | undefined;
  workspaceSelector: ComposerSelectorAccessory | undefined;
  pickerDestination: PromptDestinationOptions | null;
  selectedRepository: RepositoryOption | null;
  selectedRepositoryId: string | null;
  filteredRepositories: RepositoryOption[];
  showWorkModeSelector: boolean;
  homeBotSelected: boolean;
  pinnedHostId: string | null;
  offlineHostNotice: string | null;
  handleInputKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  submit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  onRetry: (retryText: string) => Promise<void>;
  onDismissError: () => void;
  visibleSendError: ComposerSendError | null;
}
