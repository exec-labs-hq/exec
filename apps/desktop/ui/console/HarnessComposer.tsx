import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { LoadingIndicator } from '../shared/LoadingIndicator.js';
import { PickerMenuSkeleton } from '../shared/skeletons/index.js';
import { errorMessage } from '../shared/operations.js';
import type {
  HarnessCommand,
  HarnessInventoryItem,
  HarnessModel,
  SessionReadyResult,
} from '../../../../packages/core/src/harness-host/protocol.js';
import { ChevronDownGlyph, EndGlyph, FolderGlyph, LoopGlyph, PlanGlyph, RunGlyph, SearchGlyph, TaskConversationGlyph, VoiceModeGlyph, XGlyph } from '../shared/icons.js';
import { ModeToggle } from '../shared/ModeToggle.js';
import {
  SEND_FAILURE_FALLBACK,
  withContext,
  type ComposerContextItem,
  type ComposerSendFailure,
  type ComposerSubmitRequest,
} from './composer-context.js';
import {
  extractPathsFromDataTransfer,
  extractPathsFromText,
  createPastedTextAttachment,
  formatAttachmentDisplayForSubmit,
  formatAttachmentsForSubmit,
  formatPathAttachmentsForSubmit,
  MAX_ATTACHMENTS,
  mergeAttachments,
  mergePastedTextAttachment,
  removeAttachment,
  pastedTextAttachments,
  useTauriFileDrop,
  type PromptAttachment,
  type PromptPastedTextAttachment,
} from './prompt-attachments.js';
import { PromptAttachmentChips } from './PromptAttachmentChips.js';
import { PromptDestinationPicker } from './PromptDestinationPicker.js';
import {
  showsPromptDestinationPicker,
  type PromptDestinationOptions,
  type PromptTerminalTabOption,
} from './prompt-destination.js';
import type { TerminalPromptAgent } from './terminal-prompt.js';
import type { SessionTargetRequest } from './session-target.js';
import { HarnessModelPicker } from './HarnessModelPicker.js';
import { useModelEffort } from './model-effort-store.js';
import { rememberHarnessModels, useRememberedHarnessModels } from './harness-model-cache.js';
import { readLastChatAgent, rememberLastChatAgent } from './last-chat-agent.js';
import { useReadyHarnesses } from './harness-inventory.js';
import { useExpandableComposer } from './useExpandableComposer.js';

interface RepositoryOption {
  id: string;
  name: string;
}

/**
 * What Home does with what you type.
 *
 * `loop` is only offered once a Project is chosen, because a Loop is bound to
 * one Project by definition. Choosing it hands the sentence to the Loop form
 * instead of starting a session, so nothing is sent to a coding agent from this
 * mode. */
export type HomeWorkMode = 'plan' | 'free-flow' | 'loop';

const WORK_MODES = [
  { value: 'plan', label: 'Plan', glyph: PlanGlyph },
  { value: 'free-flow', label: 'Free flow', glyph: TaskConversationGlyph },
  { value: 'loop', label: 'Loop', glyph: LoopGlyph },
] as const;

/**
 * A change of agent or model that cannot apply to the open conversation.
 *
 * `harnessId` is null for a model-only switch. The label is resolved when the
 * switch is made rather than when it is shown, so the strip names what the
 * person actually clicked even if a catalog reloads behind it.
 */
interface PromptSwitch {
  readonly harnessId: string | null;
  readonly modelId: string | null;
  readonly label: string;
}


interface HarnessComposerProps {
  layout?: 'home' | 'docked';
  placeholder?: string;
  activeHarnessId: string | null;
  activeModelId: string | null;
  activeConversationId: string | null;
  isWorking: boolean;
  isUnavailable: boolean;
  onLoadModels: (harnessId: string) => Promise<HarnessModel[]>;
  /**
   * Prepare the session this send is aimed at.
   *
   * The request names its destination. The composer must never leave the target
   * to be inferred from which agent and model it happens to be holding: an
   * asynchronously resolved model default once made a saved conversation look
   * like a different one, and the send silently went somewhere else.
   */
  onEnsureSession: (request: SessionTargetRequest) => Promise<SessionReadyResult>;
  onSubmitText: (
    text: string,
    pastedText: readonly PromptPastedTextAttachment[],
    displayText: string,
    ready: SessionReadyResult,
    /**
     * The vendor-native reasoning effort chosen for this message, or null when
     * the model has no dial. Passed with the send rather than read from the
     * composer afterwards, for the same reason the agent and model are: what
     * was on screen when Enter was pressed is what has to travel.
     */
    effort: string | null,
  ) => Promise<void>;
  /** Block submit for caller-owned prerequisites, such as a missing repository. */
  isSubmitDisabled?: boolean;
  /** When provided, submit is captured by the caller instead of starting a
   * session. Home uses this to start the selected work mode without an
   * intermediate choice screen. */
  onCapture?: (
    text: string,
    workMode: HomeWorkMode,
    pastedText: readonly PromptPastedTextAttachment[],
    displayText: string,
  ) => void;
  /** The repository-backed Home work mode. Plan is intentionally the default. */
  homeWorkMode?: HomeWorkMode;
  onHomeWorkModeChange?: (workMode: HomeWorkMode) => void;
  /** One-shot seed for the input. Applied when it transitions to a new
   * non-empty value, so it never clobbers what the person is typing. */
  initialText?: string;
  /** Called after an initial seed has been copied into the editable draft. */
  onInitialTextApplied?: (text: string) => void;
  /** One-shot pasted-text chips carried into a newly created workspace. */
  initialPastedTextAttachments?: readonly PromptPastedTextAttachment[];
  /** Called after carried pasted-text chips are owned by this composer. */
  onInitialPastedTextAttachmentsApplied?: (attachments: readonly PromptPastedTextAttachment[]) => void;
  /** Monotonic request to focus the Home prompt after navigation. */
  focusRequest?: number;
  /**
   * One-shot request to send a message the composer did not type.
   *
   * It takes the same send path as pressing Enter, so an outside surface can
   * never reach the harness by a route with different rules. When the composer
   * cannot send - no agent chosen, a turn already running, submit blocked by
   * the caller - the ask is left in the draft instead, and the person sends it.
   */
  submitRequest?: ComposerSubmitRequest | null;
  /**
   * Called once a request has been answered, by sending it or by leaving it in
   * the draft. The caller drops it here: a request left standing would be
   * answered again by the next composer to mount, which is a turn nobody asked
   * for.
   */
  onSubmitRequestHandled?: (id: number) => void;
  /**
   * One-shot notice that a send started outside the composer failed.
   *
   * Speech reaches the harness by its own route, so without this a spoken task
   * could fail while the surface that owns the draft stayed silent. Shaped like
   * {@link ComposerSubmitRequest} so every outside surface is answered through
   * one pattern, exactly once per id.
   */
  sendFailure?: ComposerSendFailure | null;
  /** Called once a failure has been shown, so it cannot be raised twice. */
  onSendFailureHandled?: (id: number) => void;
  onInvokeCommand: (
    conversationId: string,
    commandId: string,
    commandSlash: string,
    argumentText: string | null,
  ) => Promise<void>;
  onInterrupt: (conversationId: string) => Promise<void>;
  onSelectionChange?: (harnessId: string | null, modelId: string | null) => void;
  onModelChange?: (modelId: string | null) => void;
  onEnterVoice?: () => void;
  onOpenAgentSettings: () => void;
  repositoryOptions?: RepositoryOption[];
  selectedRepositoryId?: string | null;
  onRepositoryChange?: (repositoryId: string | null) => void;
  /** Attached context, shown as chips above the input and sent ahead of the
   * typed message. Owned by the caller, because what is attached outlives any
   * one draft. */
  contextItems?: readonly ComposerContextItem[];
  onRemoveContextItem?: (id: string) => void;
  /** Drop every attachment at once, from the collapsed count token. */
  onContextCleared?: () => void;
  /** Called once a submit has carried the attachments, so they can be cleared. */
  onContextConsumed?: () => void;
  /**
   * Where this prompt can be sent, when the caller has more than one answer.
   *
   * Owned by the workspace rather than assembled here, because a destination is
   * a durable conversation or a document the centre is rendering - neither of
   * which a composer can see. Home and standalone Tasks omit it: they have one
   * place to send to.
   */
  destination?: PromptDestinationOptions;
  /**
   * Terminal agents this prompt box can also be aimed at.
   *
   * A Terminal agent has no structured turn: what a person types is typed into
   * its terminal. Only a surface that can put one somewhere passes these - the
   * workspace, and Home once a repository is chosen - which is why they arrive
   * as props instead of being read from the catalog here. A standalone Task has
   * no worktree, passes none, and is unchanged.
   */
  terminalAgents?: readonly TerminalPromptAgent[];
  /**
   * The effective Terminal agent target, announced as it changes.
   *
   * Nothing is started by choosing one - no terminal is opened, no process is
   * spawned - because choosing where a message will go is not sending it. A
   * caller that has to act on the target when it is finally sent (Home, which
   * captures rather than sends) keeps it from here.
   */
  onTerminalAgentChange?: (agent: TerminalPromptAgent | null) => void;
  /**
   * Deliver this prompt to a Terminal agent.
   *
   * The caller opens that agent's terminal at this point, not when it was
   * chosen. Rejecting is how a failure is reported, exactly as for a chat send:
   * the message stays in the draft and the reason is shown above the composer.
   */
  onSubmitToTerminalAgent?: (agent: TerminalPromptAgent, text: string) => Promise<void>;
  /** Deliver a prompt into an already-open Terminal agent tab. */
  onSubmitToTerminalTab?: (terminal: PromptTerminalTabOption, text: string) => Promise<void>;
}

/**
 * An action in the switch tab.
 *
 * Sized to the composer's own row controls rather than to a dialog button: the
 * tab is chrome on the prompt box, so a 28px filled button reads as a second
 * toolbar bolted on top of the first.
 */
const stripAction =
  'flex h-6 shrink-0 items-center rounded-sm px-2 type-caption outline-none ' +
  'transition-[background,color,filter] duration-(--duration-fast) ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent ';

const toolButton =
  'flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-muted-foreground outline-none ' +
  'transition-[background,color] duration-(--duration-fast) hover:bg-muted hover:text-foreground ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent';

/**
 * Which agent the composer offers.
 *
 * Order matters and each step is a rule, not a preference:
 *
 * 1. The person's pick wins, while that agent is still available. An agent
 *    that was disabled or removed cannot linger as a selection that would fail
 *    on send.
 * 2. Otherwise the open conversation's agent, which is immutable once bound.
 * 3. Otherwise, for an unbound draft only, the agent this person last sent to,
 *    and failing that the first available one. Someone who configured an agent
 *    has already made this choice; making them make it again on every new chat
 *    is the bug, not the safeguard.
 *
 * A conversation bound to an agent that is not available resolves to nothing
 * rather than to a different agent: naming the wrong agent for saved history
 * would be a lie, and sending to it would be worse.
 */
function resolveHarnessId({
  picked,
  conversationHarnessId,
  lastUsedHarnessId,
  boundToConversation,
  inventory,
}: {
  picked: string | null;
  conversationHarnessId: string | null;
  lastUsedHarnessId: string | null;
  boundToConversation: boolean;
  inventory: HarnessInventoryItem[];
}): string | null {
  const available = (id: string | null): boolean =>
    id !== null && inventory.some((item) => item.harnessId === id);
  if (available(picked)) return picked;
  if (available(conversationHarnessId)) return conversationHarnessId;
  if (boundToConversation) return null;
  // A remembered agent is a hint, never an authority: a tool can be uninstalled
  // between sessions, and a stored id is not evidence that it still exists.
  if (available(lastUsedHarnessId)) return lastUsedHarnessId;
  return inventory[0]?.harnessId ?? null;
}

function defaultModel(item: HarnessInventoryItem | null): string | null {
  return item?.models.find((model) => model.isDefault)?.id ?? item?.models[0]?.id ?? null;
}

function commandMatch(commands: HarnessCommand[], text: string): HarnessCommand[] {
  // Extract just the command part (before any space)
  const parts = text.slice(1).split(/\s+/);
  const commandQuery = parts[0]?.toLowerCase() ?? '';
  const hasArgument = parts.length > 1 || text.endsWith(' ');

  // If user is typing an argument, hide the palette
  if (hasArgument) return [];

  // Filter commands by partial match
  if (!commandQuery) return commands;
  return commands.filter((command) =>
    command.slash.slice(1).toLowerCase().includes(commandQuery)
      || command.title.toLowerCase().includes(commandQuery),
  );
}

/**
 * One key for a harness-and-model pair, so an unchanged pair compares equal.
 *
 * A tab separator rather than a template join, because a model ID may contain
 * most punctuation but never a control character.
 */
function selectionKey(harnessId: string | null, modelId: string | null): string {
  return `${harnessId ?? ''}\t${modelId ?? ''}`;
}

/**
 * Run `report` once for each distinct `key`, including the first.
 *
 * The deliberate difference from a plain effect is that the callback is not a
 * dependency. A parent that re-renders, for any reason, must not cause the
 * child to re-announce something that has not changed: that is how a report
 * becomes a loop.
 */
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

export function HarnessComposer({
  layout = 'docked',
  placeholder,
  activeHarnessId,
  activeModelId,
  activeConversationId,
  isWorking,
  isUnavailable,
  onLoadModels,
  onEnsureSession,
  onSubmitText,
  isSubmitDisabled = false,
  onCapture,
  homeWorkMode = 'plan',
  onHomeWorkModeChange,
  initialText,
  submitRequest = null,
  onSubmitRequestHandled,
  sendFailure = null,
  onSendFailureHandled,
  onInitialTextApplied,
  initialPastedTextAttachments = [],
  onInitialPastedTextAttachmentsApplied,
  focusRequest = 0,
  onInvokeCommand,
  onInterrupt,
  onSelectionChange,
  onModelChange,
  onEnterVoice,
  onOpenAgentSettings,
  repositoryOptions = [],
  selectedRepositoryId = null,
  onRepositoryChange,
  contextItems = [],
  onRemoveContextItem,
  onContextCleared,
  onContextConsumed,
  destination,
  terminalAgents = [],
  onTerminalAgentChange,
  onSubmitToTerminalAgent,
  onSubmitToTerminalTab,
}: HarnessComposerProps): React.JSX.Element {
  // A repository selection switches Home's submit action into outcome capture.
  // The work-mode selector remains visible before that selection so Home's
  // primary workflow is discoverable from its initial state.
  const captureMode = onCapture !== undefined && selectedRepositoryId !== null;
  const { items: inventory, status: inventoryStatus } = useReadyHarnesses();
  // Settings is the single source of truth: every installed and enabled agent
  // remains offered in the selector without artificial secondary filtering.
  const selectableInventory = inventory;
  // What the person picked, or what the open conversation set. The agent the
  // composer actually offers is derived from this below: a picked agent that
  // is no longer available must not linger, and a fresh draft must not sit on
  // "Choose agent" when there is an agent to choose.
  const [pickedHarnessId, setPickedHarnessId] = useState<string | null>(activeHarnessId);
  // The Terminal agent this box is aimed at, or null when it is aimed at a chat
  // agent. Kept beside the chat pick rather than merged with it: the two answer
  // different questions, and a Terminal agent has no model or command catalog.
  const [pickedTerminalAgentId, setPickedTerminalAgentId] = useState<string | null>(null);
  // Read once per composer. This is a preference from a previous session, not a
  // live input: re-reading it mid-session would let a send in another tab move
  // the agent named in front of the person who is typing.
  const [lastUsed] = useState(readLastChatAgent);
  const [modelId, setModelId] = useState<string | null>(activeModelId);
  const [commands, setCommands] = useState<HarnessCommand[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [commandIndex, setCommandIndex] = useState(0);
  const [modelsByHarness, setModelsByHarness] = useState<Record<string, HarnessModel[]>>({});
  const [modelsLoadingFor, setModelsLoadingFor] = useState<string | null>(null);
  const [modelsLoadFailedFor, setModelsLoadFailedFor] = useState<string | null>(null);
  const [text, setText] = useState(initialText ?? '');
  const [attachments, setAttachments] = useState<PromptAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  // Seed the composer once whenever a new non-empty draft is handed in (Free
  // flow carries the Home outcome here). Guarded so it never overwrites live
  // typing and never re-fires for an unchanged or empty seed.
  const appliedInitialTextRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialText || initialText === appliedInitialTextRef.current) return;
    appliedInitialTextRef.current = initialText;
    setText(initialText);
    onInitialTextApplied?.(initialText);
  }, [initialText, onInitialTextApplied]);
  const initialPastedTextKey = initialPastedTextAttachments.map((attachment) => attachment.id).join('|');
  const appliedInitialPastedTextRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialPastedTextKey || initialPastedTextKey === appliedInitialPastedTextRef.current) return;
    appliedInitialPastedTextRef.current = initialPastedTextKey;
    setAttachments((current) => current.length === 0 ? [...initialPastedTextAttachments] : current);
    onInitialPastedTextAttachmentsApplied?.(initialPastedTextAttachments);
  }, [initialPastedTextAttachments, initialPastedTextKey, onInitialPastedTextAttachmentsApplied]);
  const [submitting, setSubmitting] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [picker, setPicker] = useState<'destination' | 'harness' | 'model' | 'repository' | null>(null);
  const [conversationOpening, setConversationOpening] = useState(false);
  const [repositorySearch, setRepositorySearch] = useState('');
  const [homeNotice, setHomeNotice] = useState<
    'free-flow' | 'terminal-repository-required' | null
  >(null);
  /**
   * A switch of agent or model asked for while a conversation is open.
   *
   * A conversation is frozen to the agent and model it was created with, so
   * changing either cannot apply to the conversation on screen: the next
   * message would start a different one. That used to happen silently - the
   * transcript was replaced by an empty chat and nothing said why - so the
   * change is held here until the person confirms it.
   */
  const [pendingSwitch, setPendingSwitch] = useState<PromptSwitch | null>(null);
  /** A confirmed switch, still waiting for the message that will start it. */
  const [armedSwitch, setArmedSwitch] = useState<PromptSwitch | null>(null);
  // The one send error on screen. A send that fails must always reach exactly
  // one visible outcome: this used to be an empty `catch`, so a rejected send
  // looked identical to the application ignoring the person.
  //
  // It carries the exact text that failed, not just the message. Retry must
  // resend what was attempted, and what was attempted is not always the draft:
  // a review fix and a spoken task both send text the draft never held.
  const [sendError, setSendError] = useState<{ message: string; text: string } | null>(null);
  const [focusCallout, setFocusCallout] = useState(false);
  const {
    composerRef,
    textareaRef: inputRef,
    controlsExpanded,
    expand,
    onBlur,
  } = useExpandableComposer({
    value: text,
    forceExpanded: isWorking,
    onCollapse: () => setFocusCallout(false),
  });
  // A chosen agent that has been removed or disabled must not linger as a
  // target that would fail on send.
  // Without a repository, Home sends a plain task to a managed agent. A
  // terminal agent needs a worktree, so it is not offered until a repository
  // has been chosen.
  const offeredTerminalAgents = layout === 'home' && selectedRepositoryId === null ? [] : terminalAgents;
  const terminalAgent = pickedTerminalAgentId
    ? offeredTerminalAgents.find((agent) => agent.id === pickedTerminalAgentId) ?? null
    : null;
  const harnessId = terminalAgent ? null : resolveHarnessId({
    picked: pickedHarnessId,
    conversationHarnessId: activeHarnessId,
    lastUsedHarnessId: lastUsed?.harnessId ?? null,
    boundToConversation: activeConversationId !== null,
    inventory: selectableInventory,
  });
  const selectorRef = useRef<HTMLDivElement>(null);
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onModelChangeRef = useRef(onModelChange);
  onModelChangeRef.current = onModelChange;
  const onTerminalAgentChangeRef = useRef(onTerminalAgentChange);
  onTerminalAgentChangeRef.current = onTerminalAgentChange;
  const selectedHarnessIdRef = useRef<string | null>(harnessId);
  selectedHarnessIdRef.current = harnessId;
  const previousActiveConversationIdRef = useRef(activeConversationId);
  const lastSyncedActiveHarnessIdRef = useRef<string | null>(activeHarnessId);
  const lastSyncedActiveModelIdRef = useRef<string | null>(activeModelId);

  useEffect(() => {
    if (!focusRequest) return;
    setFocusCallout(true);
    inputRef.current?.focus();
  }, [focusRequest]);

  useEffect(() => {
    const conversationChanged = activeConversationId !== previousActiveConversationIdRef.current;
    previousActiveConversationIdRef.current = activeConversationId;
    // A saved conversation owns its agent and effective model. In particular,
    // a null model means the harness native default, not the model chosen for
    // the tab that was active before this one.
    if (conversationChanged) {
      setPickedHarnessId(activeHarnessId);
      setModelId(activeModelId);
      lastSyncedActiveHarnessIdRef.current = activeHarnessId;
      lastSyncedActiveModelIdRef.current = activeModelId;
      setPendingSwitch(null);
      setArmedSwitch(null);
      return;
    }
    // A confirmed switch is the person's most recent instruction, so the
    // binding must not quietly overwrite it on the next unrelated render.
    if (armedSwitch) return;
    if (activeHarnessId !== lastSyncedActiveHarnessIdRef.current) {
      lastSyncedActiveHarnessIdRef.current = activeHarnessId;
      setPickedHarnessId(activeHarnessId);
    }
    if (activeModelId !== lastSyncedActiveModelIdRef.current) {
      lastSyncedActiveModelIdRef.current = activeModelId;
      setModelId(activeModelId);
    }
  }, [activeConversationId, activeHarnessId, activeModelId, armedSwitch]);

  // Commands are session-scoped. Clear the previous conversation's discovery
  // data when tabs switch so a slash command is always resolved for the chat
  // the person is currently viewing.
  useEffect(() => {
    setCommands([]);
  }, [activeConversationId]);

  useEffect(() => {
    if (!picker) return;

    const closeWhenOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !selectorRef.current?.contains(event.target)) setPicker(null);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPicker(null);
    };

    document.addEventListener('pointerdown', closeWhenOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeWhenOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [picker]);

  useEffect(() => {
    if (!homeNotice) return;
    const timeout = window.setTimeout(() => setHomeNotice(null), 4_000);
    return () => window.clearTimeout(timeout);
  }, [homeNotice]);

  const harness = selectableInventory.find((item) => item.harnessId === harnessId) ?? null;
  const rememberedModels = useRememberedHarnessModels(harnessId);
  // Live first, then whatever this agent reported last time. Home has no
  // worktree to read a catalog in, so without the remembered one it would offer
  // no model and no effort where every other surface offers both.
  const models = harnessId
    ? modelsByHarness[harnessId] ?? (harness?.models?.length ? harness.models : rememberedModels)
    : [];
  // A catalog default when there is a catalog, and otherwise the model this
  // person last used with this same agent. Home cannot read a catalog - there
  // is no worktree to run an agent in yet - so without the memory it would open
  // on a blank where every other surface opens on a real model.
  const selectedModel = modelId
    ?? models.find((model) => model.isDefault)?.id
    ?? models[0]?.id
    ?? defaultModel(harness)
    ?? (harnessId && lastUsed?.harnessId === harnessId ? lastUsed.modelId : null);
  /** A conversation exists, so its agent and model are already frozen. */
  const boundConversation = activeConversationId !== null;
  const modelLabel = (id: string | null): string =>
    (id ? models.find((model) => model.id === id)?.displayName : null) ?? id ?? 'its default model';
  const terminalDestination = destination?.terminalTabs.find(
    (terminal) => terminal.tabId === destination.selectedTerminalTabId,
  ) ?? null;
  /**
   * The Terminal agent this prompt is aimed at, however it was aimed.
   *
   * Two controls can aim at a Terminal agent - this box's agent selector, and
   * the destination selector's list of open terminals - and they must never
   * disagree about which agent the next message reaches. Resolving both here
   * means the agent selector names the terminal destination the moment one is
   * chosen, instead of continuing to show a chat agent that will not be used.
   */
  const aimedTerminalAgent: TerminalPromptAgent | null = terminalAgent
    ?? (terminalDestination
      ? {
        // A resumed session has no catalog id, so it is identified by its tab.
        // Nothing in the catalog then matches it, which is correct: the agent is
        // named in the button, and no catalog row claims to be the one selected.
        id: terminalDestination.agentId ?? terminalDestination.tabId,
        name: terminalDestination.agentName,
        icon: terminalDestination.icon,
      }
      : null);
  // The same preference the selector shows, read from the same place. The value
  // travels with the send rather than being read from the control afterwards,
  // so what was on screen when Enter was pressed is what the agent receives.
  const { effort: selectedEffort } = useModelEffort(
    models.find((model) => model.id === selectedModel) ?? null,
  );

  const loadModels = (nextHarnessId: string, force = false): void => {
    const next = selectableInventory.find((item) => item.harnessId === nextHarnessId);
    if (!next
      || next.capabilities.modelSelection === 'none'
      || next.capabilities.modelSelection === 'native_default_only'
      || (!force && modelsByHarness[nextHarnessId] !== undefined)) return;
    setModelsLoadFailedFor((current) => current === nextHarnessId ? null : current);
    setModelsLoadingFor(nextHarnessId);
    void onLoadModels(nextHarnessId)
      .then((loaded) => {
        setModelsByHarness((current) => ({ ...current, [nextHarnessId]: loaded }));
        rememberHarnessModels(nextHarnessId, loaded);
        // Only an unbound draft takes a catalog default. A bound conversation
        // already has an effective model - possibly the harness native default,
        // stored as null - and seeding a concrete id over it would make the next
        // send look like a deliberate model change.
        if (selectedHarnessIdRef.current === nextHarnessId && activeConversationId === null) {
          setModelId((current) => current ?? loaded.find((model) => model.isDefault)?.id ?? loaded[0]?.id ?? null);
        }
      })
      .catch(() => {
        // Leave failures uncached so selecting the harness again retries its catalog.
        setModelsLoadFailedFor(nextHarnessId);
      })
      .finally(() => {
        setModelsLoadingFor((current) => current === nextHarnessId ? null : current);
      });
  };

  useEffect(() => {
    if (harnessId) loadModels(harnessId);
  }, [harnessId, selectableInventory]);

  // Report the selection when the selection changes, and only then.
  //
  // These callbacks are written inline at every call site, so their identity
  // changes on every render of the parent. Depending on that identity made the
  // composer re-announce an unchanged selection on every render, which is a
  // render-to-parent-state loop waiting for one non-idempotent parent handler
  // to close it. Comparing the reported value instead means an unchanged
  // selection is silent no matter how the parent re-renders.
  useReportOnChange(selectionKey(harnessId, selectedModel), () => {
    onModelChangeRef.current?.(selectedModel);
    onSelectionChangeRef.current?.(harnessId, selectedModel);
  });
  useReportOnChange(terminalAgent?.id ?? null, () => {
    onTerminalAgentChangeRef.current?.(terminalAgent);
  });

  // A plan is authored into a document by an agent whose repository-read
  // boundary is enforced, which a terminal program driving its own interface is
  // not. Terminal agents stay listed - hiding an agent someone has installed is
  // its own confusion - but choosing Plan releases one rather than leaving the
  // mode and the agent contradicting each other.
  useEffect(() => {
    if (captureMode && homeWorkMode === 'plan') setPickedTerminalAgentId(null);
  }, [captureMode, homeWorkMode]);

  // Check if harness supports command discovery
  const supportsCommandDiscovery = harness?.capabilities.commandDiscovery !== 'none';
  const supportsExecutableCommands = harness?.capabilities.executableCommands !== false;
  const isPassThroughMode = !supportsCommandDiscovery || !supportsExecutableCommands;

  // Slash commands are a chat-agent protocol. A Terminal agent reads its own
  // input, so a leading slash is text it interprets, not a palette to open.
  const showCommandPalette = !captureMode && !terminalAgent && text.startsWith('/');
  const visibleCommands = showCommandPalette && !isPassThroughMode
    ? commandMatch(commands.filter((command) => command.executable), text)
    : [];

  // Reset command selection when visible commands change
  useEffect(() => {
    setCommandIndex(0);
  }, [visibleCommands.length, text]);

  const selectCommand = (command: HarnessCommand): void => {
    setText(`${command.slash}${command.argumentHint ? ' ' : ''}`);
    setCommandIndex(0);
  };

  const ensureSession = async (): Promise<SessionReadyResult | null> => {
    if (!harnessId || preparing || isUnavailable) return null;
    setPreparing(true);
    setCommandsLoading(true);
    try {
      const ready = await onEnsureSession({
        conversationId: activeConversationId,
        harnessId,
        // A bound conversation owns its model, so only what the person actually
        // picked travels. An unbound draft needs a concrete model to start with.
        modelId: activeConversationId === null ? selectedModel : modelId,
      });
      setCommands(ready.commands);
      setModelsByHarness((current) => ({ ...current, [harnessId]: ready.models }));
      rememberHarnessModels(harnessId, ready.models);
      // What was actually used, recorded once it is known to have worked. Home
      // has no worktree to read a model catalog in, so without this memory it
      // has nothing to show but "Choose model" on a machine that has been
      // sending to the same agent all week.
      rememberLastChatAgent(harnessId, selectedModel);
      return ready;
    } finally {
      setPreparing(false);
      setCommandsLoading(false);
    }
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    await sendComposer(text);
  };

  /**
   * The one path a message takes to the harness.
   *
   * The draft is passed in rather than read from state so a caller that has
   * just produced an ask can send it in the same commit, and so this function
   * has exactly one source of truth for what is being sent.
   */
  const sendComposer = async (draft: string): Promise<void> => {
    const typed = draft.trim();
    // Attached context is a message on its own: a person who attaches a finding
    // and presses Enter has said everything they meant to say.
    const withCtx = withContext(contextItems, typed);
    // Path attachments are already agent-readable. Pasted text is deliberately
    // absent here: native code writes it into the private conversation store
    // and sends the resulting file path to the harness.
    const pathAttachmentText = formatPathAttachmentsForSubmit(attachments, withCtx);
    const pastedText = pastedTextAttachments(attachments);
    const displayText = formatAttachmentDisplayForSubmit(attachments, withCtx);
    if (
      (!pathAttachmentText && pastedText.length === 0)
      || submitting
      || isSubmitDisabled
      || (isUnavailable && !terminalDestination)
    ) return;
    if (!terminalAgent && !harnessId) return;
    // A terminal runs in a worktree, and Home makes one from a repository. The
    // agent is offered before that choice is made, so this is where the missing
    // piece is named - rather than hiding the agent and explaining nothing.
    if (terminalRequiresRepository) {
      setHomeNotice('terminal-repository-required');
      return;
    }
    // A new attempt supersedes the previous one's error, so a stale failure
    // never sits above a send that is currently running.
    setSendError(null);
    // Sending while a switch is waiting to be answered answers it: this message
    // continues the chat that is open, so the question is no longer standing.
    if (pendingSwitch) setPendingSwitch(null);
    setSubmitting(true);
    try {
      // Capture mode is the Home entry. It deliberately starts no agent
      // session, and starts the chosen work mode directly from Home.
      if (captureMode) {
        // Home creates its conversation after capture. Preserve the raw pasted
        // bytes separately so that later session send can materialize them.
        //
        // Aimed at a Terminal agent there is no conversation and no private
        // store to hand a pasted body to, so the capture carries everything
        // inline - the same text the terminal send below would have built.
        onCapture?.(
          terminalAgent ? formatAttachmentsForSubmit(attachments, withCtx) : pathAttachmentText,
          homeWorkMode,
          terminalAgent ? [] : pastedText,
          displayText,
        );
        setText('');
        setAttachments([]);
        onContextConsumed?.();
        return;
      }

      // A Terminal agent has one input, the keyboard, and no private store to
      // hand a pasted body to. So everything travels as text: attached paths as
      // paths, a pasted body inline, exactly as the person would have typed it.
      if (terminalAgent) {
        if (!onSubmitToTerminalAgent) return;
        await onSubmitToTerminalAgent(terminalAgent, formatAttachmentsForSubmit(attachments, withCtx));
        setText('');
        setAttachments([]);
        onContextConsumed?.();
        return;
      }

      if (terminalDestination) {
        if (!onSubmitToTerminalTab) return;
        await onSubmitToTerminalTab(
          terminalDestination,
          formatAttachmentsForSubmit(attachments, withCtx),
        );
        setText('');
        setAttachments([]);
        onContextConsumed?.();
        return;
      }

      // For harnesses WITH command discovery, try to execute as a known command
      // Commands are what the person typed, never the attached context.
      if (attachments.length === 0 && typed.startsWith('/') && !isPassThroughMode && commands.length > 0) {
        const [slash, ...argument] = typed.split(/\s+/);
        const command = commands.find((candidate) => candidate.slash === slash);
        if (command?.executable) {
          const ready = await ensureSession();
          if (!ready) return;
          const currentCommand = ready.commands.find((candidate) => candidate.slash === slash);
          if (currentCommand?.executable) {
            await onInvokeCommand(
              ready.binding.sessionId,
              currentCommand.id,
              currentCommand.slash,
              argument.join(' ') || null,
            );
            setText('');
            setAttachments([]);
            return;
          }
        }
      }

      // For pass-through mode OR regular prompts:
      // Send the text as-is (including /commands) - the harness will interpret it
      const ready = await ensureSession();
      if (!ready) return;
      await onSubmitText(pathAttachmentText, pastedText, displayText, ready, selectedEffort);
      setText('');
      setAttachments([]);
      onContextConsumed?.();
    } catch (reason) {
      // The draft is preserved so a transient harness failure is recoverable.
      // Silence was the defect: a person who pressed Enter must always learn
      // whether their message went, and the failure already carries a message
      // written for them to read.
      setSendError({ message: errorMessage(reason, SEND_FAILURE_FALLBACK), text: draft });
    } finally {
      setSubmitting(false);
    }
  };

  const chooseHarness = (nextHarnessId: string): void => {
    const next = selectableInventory.find((item) => item.harnessId === nextHarnessId) ?? null;
    if (!next) return;
    setPicker(null);
    // Choosing the agent that is already chosen is not a choice. It used to
    // reset the model to this agent's catalog default, which forked the
    // conversation for someone who had changed nothing at all.
    if (nextHarnessId === harnessId && !terminalAgent) return;
    if (boundConversation) {
      setPendingSwitch({ harnessId: nextHarnessId, modelId: defaultModel(next), label: next.displayName });
      return;
    }
    setPickedTerminalAgentId(null);
    setPickedHarnessId(nextHarnessId);
    lastSyncedActiveHarnessIdRef.current = nextHarnessId;
    const availableModels = (nextHarnessId ? modelsByHarness[nextHarnessId] : undefined) ?? next.models ?? [];
    const nextModel = availableModels.find((model) => model.isDefault)?.id
      ?? availableModels[0]?.id
      ?? defaultModel(next);
    setModelId(nextModel);
    lastSyncedActiveModelIdRef.current = nextModel;
    onModelChange?.(nextModel);
    onSelectionChange?.(nextHarnessId, nextModel);
    setCommands([]);
    destination?.onSelectConversation();
  };

  /**
   * Aim the box at a Terminal agent.
   *
   * When that agent is already running in this worktree, the prompt is aimed at
   * the terminal it is running in and that terminal is brought to the front.
   * The agent is right there with its own output and its own input box, and
   * typing at it from behind another tab is the version of this that feels
   * broken - the message lands somewhere the person cannot see.
   *
   * With no terminal open this stays deliberately inert: nothing opens and
   * nothing starts. The terminal is opened by the first message actually sent
   * to it, so choosing an agent to think about cannot spawn a process nobody
   * asked for.
   */
  const chooseTerminalAgent = (agent: TerminalPromptAgent): void => {
    const running = destination?.terminalTabs.find((terminal) => terminal.agentId === agent.id);
    if (running) {
      // Aimed as a destination rather than as a bare agent, so one send has one
      // target: the terminal the person is now looking at, not a second copy of
      // the same agent opened beside it.
      setPickedTerminalAgentId(null);
      destination?.onSelectTerminalTab(running.tabId);
      setCommands([]);
      setPicker(null);
      return;
    }
    setPickedTerminalAgentId(agent.id);
    setCommands([]);
    destination?.onSelectConversation();
    setPicker(null);
  };

  const chooseModel = (nextModelId: string): void => {
    setPicker(null);
    // The row the menu already marks as selected is not a change of mind if it
    // was already explicitly chosen. A conversation that stored no model shows
    // the agent's default here, so clicking it sets it explicitly for an unbound draft.
    if (nextModelId === modelId && nextModelId === selectedModel) return;
    if (boundConversation) {
      if (nextModelId === selectedModel) return;
      setPendingSwitch({ harnessId: null, modelId: nextModelId, label: modelLabel(nextModelId) });
      return;
    }
    setModelId(nextModelId);
    lastSyncedActiveModelIdRef.current = nextModelId;
    onModelChange?.(nextModelId);
    onSelectionChange?.(harnessId, nextModelId);
    setCommands([]);
  };

  /** Take the switch, to start with the next message rather than right now. */
  const confirmSwitch = (next: PromptSwitch): void => {
    if (next.harnessId) {
      setPickedTerminalAgentId(null);
      setPickedHarnessId(next.harnessId);
      lastSyncedActiveHarnessIdRef.current = next.harnessId;
      destination?.onSelectConversation();
    }
    setModelId(next.modelId);
    lastSyncedActiveModelIdRef.current = next.modelId;
    onModelChange?.(next.modelId);
    onSelectionChange?.(next.harnessId ?? harnessId, next.modelId);
    setCommands([]);
    setPendingSwitch(null);
    setArmedSwitch(next);
  };

  /** Continue this conversation with the chosen model. */
  const continueThisChat = (): void => {
    if (pendingSwitch?.modelId && (!pendingSwitch.harnessId || pendingSwitch.harnessId === activeHarnessId)) {
      const nextModel = pendingSwitch.modelId;
      setModelId(nextModel);
      onModelChange?.(nextModel);
      onSelectionChange?.(activeHarnessId, nextModel);
    } else {
      setPickedHarnessId(activeHarnessId);
      setModelId(activeModelId);
    }
    setPendingSwitch(null);
    setArmedSwitch(null);
    setCommands([]);
  };

  /** Put the conversation's own agent and model back. */
  const keepThisChat = (): void => {
    setPendingSwitch(null);
    setArmedSwitch(null);
    setPickedHarnessId(activeHarnessId);
    setModelId(activeModelId);
    onModelChange?.(activeModelId);
    onSelectionChange?.(activeHarnessId, activeModelId);
    setCommands([]);
  };


  const chooseHomeWorkMode = (nextMode: HomeWorkMode): void => {
    onHomeWorkModeChange?.(nextMode);
    setHomeNotice(nextMode === 'free-flow' ? 'free-flow' : null);
    setPicker(null);
  };

  const handleTextChange = (next: string): void => {
    // Typed paths like '/var/folders/.../Screenshot 2026-09-02 at 1.03.39 AM.png'
    // (quoted to keep spaces) become chips instead of staying in the draft.
    // Unquoted absolute paths without spaces are also promoted, keeping the
    // typed prompt readable while preserving the reference.
    const { paths, remaining } = extractPathsFromText(next);
    if (paths.length > 0) {
      setAttachments((current) => mergeAttachments(current, paths));
      setText(remaining);
      setSendError(null);
      if (remaining.trim().startsWith('/') && !isPassThroughMode && commands.length === 0 && !captureMode && !terminalAgent) {
        void ensureSession();
      }
      return;
    }
    setText(next);
    // Editing the draft supersedes the attempt that failed.
    setSendError(null);
    // Only fetch commands for harnesses that support command discovery
    if (!captureMode && !terminalAgent && next.startsWith('/') && !isPassThroughMode && commands.length === 0) {
      void ensureSession();
    }
  };

  const handleDragOver = (event: React.DragEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  };

  const handleDragLeave = (event: React.DragEvent<HTMLFormElement>): void => {
    event.preventDefault();
    // Only clear when leaving the form itself, not a child.
    if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOver(false);
  };

  const handleDrop = (event: React.DragEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setDragOver(false);
    const paths = extractPathsFromDataTransfer(event.dataTransfer);
    if (paths.length > 0) {
      setAttachments((current) => mergeAttachments(current, paths));
      expand();
      // Tauri may also provide file paths via dataTransfer.files[].path;
      // the helper already covers text/plain and text/uri-list fallbacks.
      return;
    }
    // If the drop was plain text that contains a single absolute path with
    // spaces (not captured as multiple tokens), treat the whole string as a
    // path when it looks like one.
    const plain = event.dataTransfer.getData('text/plain');
    if (plain && plain.trim() && plain.trim().includes('/') && !plain.includes('\n')) {
      const candidate = plain.trim().replace(/^['"]|['"]$/g, '');
      if (candidate.includes('/')) {
        setAttachments((current) => mergeAttachments(current, [candidate]));
        expand();
      }
    }
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const plain = event.clipboardData?.getData('text/plain') ?? '';
    if (!plain) return;
    const trimmed = plain.trim();
    const looksLikeSinglePath = (trimmed.startsWith('/') || trimmed.startsWith('~/') || trimmed.startsWith('file://'))
      && trimmed.includes('/')
      && !trimmed.includes('\n')
      && trimmed.length > 2
      && trimmed.length < 4096;
    if (looksLikeSinglePath) {
      // Single-path paste becomes a chip, not inserted text.
      const { paths } = extractPathsFromText(trimmed);
      const effective = paths.length > 0 ? paths : [trimmed.replace(/^['"]|['"]$/g, '').trim()];
      const valid = effective.filter((candidate) => candidate.includes('/'));
      if (valid.length > 0) {
        event.preventDefault();
        setAttachments((current) => mergeAttachments(current, valid));
        expand();
        return;
      }
    }

    const pastedTextAttachment = createPastedTextAttachment(plain);
    // Do not consume clipboard text when every existing attachment slot is in
    // use. Falling back to normal textarea paste keeps the person's text safe.
    if (!pastedTextAttachment || attachments.length >= MAX_ATTACHMENTS) return;
    event.preventDefault();
    setAttachments((current) => mergePastedTextAttachment(current, pastedTextAttachment));
    expand();
  };

  const handleTauriDrop = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    setAttachments((current) => mergeAttachments(current, paths));
    expand();
  }, [expand]);

  const handleTauriDragOver = useCallback((over: boolean) => {
    setDragOver(over);
  }, []);

  useTauriFileDrop(handleTauriDrop, handleTauriDragOver, composerRef as React.RefObject<HTMLElement | null>);

  const hasTypedPrompt = text.trim().length > 0;
  const hasAttachments = attachments.length > 0;
  const hasPrompt = hasTypedPrompt || hasAttachments;
  const disabled = isSubmitDisabled || submitting || preparing || conversationOpening || (isUnavailable && !terminalDestination)
    || (!harnessId && !terminalAgent && !terminalDestination);
  const selectedRepository = repositoryOptions.find((repository) => repository.id === selectedRepositoryId) ?? null;
  const filteredRepositories = repositoryOptions.filter((repository) =>
    repository.name.toLowerCase().includes(repositorySearch.trim().toLowerCase()),
  );
  const showRepositorySelector = layout === 'home' && !!onRepositoryChange;
  const showWorkModeSelector = layout === 'home' && !!onCapture && !!onHomeWorkModeChange;
  // Narrowed rather than a boolean, so the picker cannot be rendered without
  // the destinations it exists to offer.
  // Hidden while the box is aimed at a Terminal agent: a conversation or
  // document destination would contradict the agent named right beside it.
  // Choosing a chat agent, or opening a conversation, brings it back.
  const pickerDestination = layout === 'docked' && !terminalAgent && showsPromptDestinationPicker(destination)
    ? destination
    : null;
  // The work mode (Plan / Free flow) selector is only meaningful once a
  // repository is chosen, so Home hides it until then.
  const showWorkModeSelectorControl = showWorkModeSelector && selectedRepositoryId !== null;
  const terminalRequiresRepository = showWorkModeSelector
    && terminalAgent !== null
    && selectedRepositoryId === null;
  const modelsLoading = modelsLoadingFor === harnessId;
  const modelsLoadFailed = modelsLoadFailedFor === harnessId;

  // A send asked for from outside, answered exactly once per request id. The
  // guard is a ref rather than state so a re-render cannot repeat a turn, and
  // an unsendable request degrades to a seeded draft rather than being lost.
  const handledSubmitRequestRef = useRef(0);
  useEffect(() => {
    if (!submitRequest || submitRequest.id === handledSubmitRequestRef.current) return;
    handledSubmitRequestRef.current = submitRequest.id;
    onSubmitRequestHandled?.(submitRequest.id);
    const canSend = !disabled && !isWorking && !captureMode;
    if (!canSend) {
      setText((current) => current.trim() ? current : submitRequest.text);
      inputRef.current?.focus();
      return;
    }
    void sendComposer(submitRequest.text);
    // The request is the trigger; everything else is read when it fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitRequest]);

  // A failure from a send that started elsewhere, shown once per id. Answering
  // it here keeps one error on screen with one owner, so speech and typing
  // cannot each raise their own.
  const handledSendFailureRef = useRef(0);
  useEffect(() => {
    if (!sendFailure || sendFailure.id === handledSendFailureRef.current) return;
    handledSendFailureRef.current = sendFailure.id;
    onSendFailureHandled?.(sendFailure.id);
    setSendError({
      message: sendFailure.message || SEND_FAILURE_FALLBACK,
      text: sendFailure.text,
    });
    // The failure is the trigger; everything else is read when it fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendFailure]);

  // An error belongs to the conversation it happened in, so it must not follow
  // the person to another one.
  useEffect(() => {
    setSendError(null);
  }, [activeConversationId]);


  return (
    <>
      {/* A failed send is scoped to the draft that failed, so its explanation and
          its retry sit directly above the composer rather than in a global
          surface. In flow, so it never covers the last message. */}
      {sendError && (
        <div className="mb-2 w-full min-w-0">
          <Banner
            status="error"
            title="Couldn&rsquo;t send that message"
            description={sendError.message}
            container="card"
            isDismissable
            onDismiss={() => setSendError(null)}
            endContent={sendError.text.trim() ? (
              <Button
                label="Try again"
                variant="ghost"
                size="sm"
                onClick={() => void sendComposer(sendError.text)}
              />
            ) : undefined}
          />
        </div>
      )}
      {/* A switch of agent or model, answered where it was asked for.
          Attached to the prompt box because that is where the change was made
          and where its consequence lands: the next message. In flow above the
          composer, so it can never cover the conversation it is about. */}
      {(pendingSwitch || armedSwitch) && (
        <div
          className={
            // A tab on the prompt box, not a banner over it. Inset equally on
            // both sides to the box's own text margin, and overlapping the box
            // border by a hairline so the two read as one object rather than
            // two stacked cards.
            // `self-stretch` rather than `w-full`: the composer is docked in a
            // centring column, where a plain flex item shrinks to its content.
            // Stretching takes the box's width and the margins take it back in
            // equally on both sides.
            '-mb-px flex self-stretch items-center gap-3 rounded-t-card '
            + 'border border-b-0 border-border-strong bg-card px-3 py-1.5 '
            + (layout === 'home' ? 'mx-4' : 'mx-3')
          }
          /* A question with actions is a group; the answer to it is a status. */
          role={pendingSwitch ? 'group' : 'status'}
          aria-label={pendingSwitch ? 'Switch agent or model' : undefined}
          aria-live={pendingSwitch ? undefined : 'polite'}
        >
          {pendingSwitch ? (
            <>
              <p className="min-w-0 flex-1 truncate type-caption text-foreground">
                Start a new chat with {pendingSwitch.label}?
              </p>
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" onClick={continueThisChat} className={stripAction + 'text-muted-foreground hover:bg-muted hover:text-foreground'}>
                  Continue this chat
                </button>
                <button
                  type="button"
                  onClick={() => confirmSwitch(pendingSwitch)}
                  className={stripAction + 'border border-border-strong bg-muted text-foreground hover:border-border-strong hover:brightness-110'}
                >
                  New chat
                </button>
              </div>
            </>
          ) : armedSwitch && (
            <>
              <p className="min-w-0 flex-1 truncate type-caption text-muted-foreground">
                Next message starts a new chat with <span className="text-foreground">{armedSwitch.label}</span>.
              </p>
              <button type="button" onClick={keepThisChat} className={stripAction + 'text-muted-foreground hover:bg-muted hover:text-foreground'}>
                Undo
              </button>
            </>
          )}
        </div>
      )}
      <form
        ref={composerRef}
        onSubmit={(event) => void submit(event)}
        onPointerDownCapture={expand}
        onFocusCapture={expand}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onBlur={(event) => {
          onBlur(event);
        }}
        className={
          // The collapsed composer owns its simple bottom gap. Expanded actions
          // are an overlay, never a second layout row beneath the textarea.
          'relative flex w-full min-w-0 flex-col overflow-visible transition-[border-color,box-shadow,padding] duration-(--duration-medium) ease-emphasized ' +
          (controlsExpanded ? '' : 'pb-4 ') +
          (dragOver ? 'ring-1 ring-primary/20 ' : '') +
          (layout === 'home'
            ? 'rounded-card border bg-card pl-4 pr-1 shadow-home-composer focus-within:shadow-home-composer-focus ' + (focusCallout || dragOver ? 'border-primary' : 'border-border-strong focus-within:border-border-strong')
            // The docked composer is defined by its border, like every other
            // input on the surface. It sits on the pane, not above it.
            : 'rounded-t-dock border border-b-0 border-border-strong bg-card/90 shadow-inset-hairline backdrop-blur-xl focus-within:border-border-strong')
        }
        aria-label="Prompt composer"
      >
        {/* Slash command palette */}
        {showCommandPalette && (
          <div className="absolute bottom-[calc(100%+8px)] left-0 right-0 max-h-64 overflow-y-auto rounded-card border border-border-strong bg-card">
            {isPassThroughMode ? (
              // Pass-through mode: show hint that command will be sent to harness
              <div className="px-3 py-2.5">
                <p className="type-caption text-foreground">
                  Type your command and press Enter
                </p>
                <p className="mt-1 type-caption text-muted-foreground">
                  {harness?.displayName ?? 'The agent'} will interpret it directly.
                </p>
              </div>
            ) : commandsLoading ? (
              // Loading state
              <div className="p-1">
                <PickerMenuSkeleton count={3} />
              </div>
            ) : visibleCommands.length > 0 ? (
              // Command list
              <div role="listbox" aria-label="Commands">
                {visibleCommands.slice(0, 12).map((command, index) => (
                  <button
                    key={command.id}
                    type="button"
                    role="option"
                    aria-selected={index === commandIndex}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setCommandIndex(index)}
                    onClick={() => selectCommand(command)}
                    className={
                      'flex w-full items-center gap-3 px-3 py-2 text-left transition-colors duration-(--duration-fast) ' +
                      (index === commandIndex ? 'bg-muted' : 'hover:bg-muted')
                    }
                  >
                    <span className="font-mono text-[12px] text-foreground">{command.slash}</span>
                    <span className="min-w-0 flex-1 truncate type-caption text-muted-foreground">
                      {command.description ?? command.title}
                    </span>
                    {command.argumentHint && (
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground/70">
                        {command.argumentHint}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ) : commands.length === 0 ? (
              // No commands loaded yet
              <div className="p-1">
                <PickerMenuSkeleton count={3} />
              </div>
            ) : (
              // No matching commands
              <div className="px-3 py-2.5">
                <p className="type-caption text-muted-foreground">No matching commands</p>
              </div>
            )}
          </div>
        )}
        <div
          ref={selectorRef}
          className={'flex w-full min-h-9 shrink-0 items-center gap-1 ' + (layout === 'home' ? 'flex-wrap py-1' : 'h-9 border-b border-border/70 px-3')}
        >
          {showRepositorySelector && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setPicker((current) => current === 'repository' ? null : 'repository')}
                className="flex h-6 max-w-[168px] items-center gap-1 rounded-sm px-1.5 type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
                aria-haspopup="listbox"
                aria-expanded={picker === 'repository'}
                aria-label={selectedRepository ? `Selected Project: ${selectedRepository.name}` : 'Choose Project'}
                title={selectedRepository?.name ?? 'Choose Project'}
              >
                <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                <span className="truncate">{selectedRepository?.name ?? 'Projects'}</span>
                <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
              </button>
              {picker === 'repository' && (
                <div role="listbox" aria-label="Choose Project" className="absolute bottom-[calc(100%+6px)] left-0 z-40 w-[280px] overflow-hidden rounded-card border border-border-strong bg-card p-1.5">
                  <label className="mb-1 flex h-8 items-center gap-1.5 rounded-sm px-2 text-muted-foreground">
                    <Icon icon={SearchGlyph} size="xsm" color="inherit" />
                    <input
                      value={repositorySearch}
                      onChange={(event) => setRepositorySearch(event.target.value)}
                      placeholder="Search Projects"
                      className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
                    />
                  </label>
                  <div className="max-h-[160px] overflow-y-auto py-0.5">
                    {filteredRepositories.length === 0 ? (
                      <p className="px-2 py-2 text-[12.5px] text-muted-foreground">No Projects found.</p>
                    ) : filteredRepositories.map((repository) => {
                      const selected = repository.id === selectedRepositoryId;
                      return (
                        <button
                          key={repository.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => {
                            onRepositoryChange(repository.id);
                            setPicker(null);
                            setRepositorySearch('');
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                        >
                          <Icon icon={FolderGlyph} size="xsm" color="secondary" />
                          <span className="min-w-0 flex-1 truncate">{repository.name}</span>
                          {selected && <span className="text-[14px] leading-none text-foreground">✓</span>}
                        </button>
                      );
                    })}
                  </div>
                  {selectedRepository && (
                    <div className="mt-1 border-t border-border pt-1">
                      <button
                        type="button"
                        className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                        onClick={() => {
                          onRepositoryChange(null);
                          setPicker(null);
                          setRepositorySearch('');
                        }}
                      >
                        <Icon icon={EndGlyph} size="xsm" color="inherit" />
                        <span>Do not use a Project</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          <HarnessModelPicker
            inventory={selectableInventory}
            harnessId={harnessId}
            modelId={selectedModel}
            models={models}
            modelsLoading={modelsLoading}
            modelsLoadFailed={modelsLoadFailed}
            inventoryLoading={inventoryStatus === 'loading'}
            terminalAgents={offeredTerminalAgents}
            terminalAgent={aimedTerminalAgent}
            onTerminalAgentChange={chooseTerminalAgent}
            picker={picker === 'harness' || picker === 'model' ? picker : null}
            onPickerChange={setPicker}
            onHarnessChange={chooseHarness}
            onModelChange={chooseModel}
            onRetryModels={() => {
              if (harnessId) loadModels(harnessId, true);
            }}
            onOpenAgentSettings={onOpenAgentSettings}
          />
          {(pickerDestination || contextItems.length > 0) && (
            /* Destination and attachment both describe this outgoing message.
               The cluster stays right-aligned, with an attachment retaining the
               final position and the destination immediately before it. */
            <div className="ml-auto flex min-w-0 items-center gap-1">
              {pickerDestination && (
                <PromptDestinationPicker
                  options={pickerDestination}
                  open={picker === 'destination'}
                  onOpenChange={(open) => setPicker(open ? 'destination' : null)}
                  onOpeningChange={setConversationOpening}
                />
              )}
              {contextItems.length > 0 && (
                /* Attached context is another fact about this send, not a second
                   row of chrome above the prompt. No "Attached" label: a token
                   with a remove control is self-evident, and many attachments
                   collapse to a count because a composer is not a file list. */
                <div className="flex min-w-0 items-center gap-1">
                  {contextItems.length === 1 && contextItems[0] ? (
                    <span
                      title={contextItems[0].detail}
                      className="flex h-6 min-w-0 max-w-[13rem] items-center gap-1 rounded-pill bg-muted pl-2 pr-0.5 type-micro text-muted-foreground"
                    >
                      <span className="min-w-0 truncate">{contextItems[0].label}</span>
                      <Tooltip content="Remove attachment" hasHoverIndication={false}>
                        <button
                          type="button"
                          aria-label={`Remove ${contextItems[0].detail}`}
                          onClick={() => onRemoveContextItem?.(contextItems[0]!.id)}
                          className="grid h-5 w-5 shrink-0 place-items-center rounded-pill transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                        >
                          <Icon icon={XGlyph} size="xsm" color="inherit" />
                        </button>
                      </Tooltip>
                    </span>
                  ) : (
                    <span
                      title={contextItems.map((item) => item.detail).join('\n')}
                      className="flex h-6 items-center gap-1 rounded-pill bg-muted pl-2 pr-0.5 type-micro text-muted-foreground"
                    >
                      <span>{contextItems.length} findings</span>
                      <Tooltip content="Remove attached findings" hasHoverIndication={false}>
                        <button
                          type="button"
                          aria-label="Remove attached findings"
                          onClick={() => onContextCleared?.()}
                          className="grid h-5 w-5 shrink-0 place-items-center rounded-pill transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                        >
                          <Icon icon={XGlyph} size="xsm" color="inherit" />
                        </button>
                      </Tooltip>
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
          {showWorkModeSelectorControl && (
            <ModeToggle
              ariaLabel="Work mode"
              value={homeWorkMode}
              items={WORK_MODES}
              onChange={chooseHomeWorkMode}
              className="ml-auto w-[90px]"
            />
          )}
        </div>
        {dragOver && (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] border border-dashed border-primary/40 bg-primary/[0.04] backdrop-blur-[1px]">
            <p className="rounded-sm border border-border bg-card px-2.5 py-1 text-[12px] font-medium text-foreground">Drop file to attach as path</p>
          </div>
        )}
        <PromptAttachmentChips
          attachments={attachments}
          onRemove={(id) => setAttachments((current) => removeAttachment(current, id))}
          className={layout === 'home' ? 'px-0' : 'px-4'}
        />
        <textarea
          ref={inputRef}
          rows={1}
          value={text}
          onChange={(event) => handleTextChange(event.target.value)}
          onPaste={handlePaste}
          onKeyDown={(event) => {
            // Handle command palette navigation
            if (showCommandPalette && visibleCommands.length > 0) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setCommandIndex((i) => Math.min(i + 1, visibleCommands.length - 1));
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setCommandIndex((i) => Math.max(i - 1, 0));
                return;
              }
              if (event.key === 'Tab') {
                event.preventDefault();
                const selected = visibleCommands[commandIndex];
                if (selected) selectCommand(selected);
                return;
              }
            }
            // Escape closes command palette
            if (event.key === 'Escape' && showCommandPalette) {
              event.preventDefault();
              setText('');
              return;
            }
            // Enter submits
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={placeholder ?? (terminalAgent
            ? `Message ${terminalAgent.name}`
            : terminalDestination
              ? `Message ${terminalDestination.title}`
            : harness
              ? `Ask ${harness.displayName}, or type / for commands`
              : 'Choose an agent to start')}
          aria-label="Task for coding agent"
          className={
            'block w-full resize-none bg-transparent pt-3.5 text-[14.5px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/70 transition-[height] duration-(--duration-medium) ease-emphasized ' +
            (layout === 'home'
              ? (controlsExpanded ? 'pl-0 pr-12' : 'px-0')
              : (controlsExpanded ? 'pl-4 pr-12' : 'px-4'))
          }
        />
        <div className={'absolute bottom-3 right-4 z-10 grid overflow-hidden transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized ' + (controlsExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
          <div className="min-h-0 overflow-hidden">
            <div className="flex items-center gap-1">
              <div className="ml-auto flex items-center gap-1">
                {onEnterVoice && (
                  <Tooltip content="Switch to voice" hasHoverIndication={false}>
                    <button type="button" onClick={onEnterVoice} className={`${toolButton} h-8 w-8 justify-center`} aria-label="Switch to voice">
                      <Icon icon={VoiceModeGlyph} size="sm" color="inherit" />
                    </button>
                  </Tooltip>
                )}
                {isWorking && activeConversationId && !terminalDestination ? (
                  <button type="button" onClick={() => void onInterrupt(activeConversationId)} className="flex h-8 items-center justify-center rounded-sm bg-muted px-2 type-button text-foreground transition-[opacity,transform] duration-(--duration-fast) hover:bg-accent active:scale-95" aria-label="Cancel running task">
                    Cancel
                  </button>
                ) : (
                  <Tooltip content={submitting || preparing ? 'Sending task' : 'Send task'} hasHoverIndication={false}>
                    <button type="submit" disabled={disabled || !hasPrompt} className="flex h-8 w-8 items-center justify-center rounded-sm bg-agent text-foreground dark:text-primary-foreground shadow-control transition-[opacity,transform] duration-(--duration-fast) enabled:hover:brightness-110 enabled:active:scale-95 disabled:bg-muted disabled:text-muted-foreground" aria-label={submitting || preparing ? 'Sending task' : 'Send task'}>
                    {submitting || preparing ? (
                      <LoadingIndicator label="Sending task" visuallyHidden />
                    ) : (
                      <Icon icon={RunGlyph} size="sm" color="inherit" />
                    )}
                    </button>
                  </Tooltip>
                )}
              </div>
            </div>
          </div>
        </div>
        {homeNotice && (
          <div
            className="absolute bottom-[calc(100%+8px)] right-0 z-40 rounded-sm border border-border-strong bg-card px-3 py-2 type-caption text-foreground shadow-panel"
            role="status"
            aria-live="polite"
          >
            {homeNotice === 'free-flow'
              ? 'Plan is recommended to make your work more effective.'
              : `Choose a repository for ${terminalAgent?.name ?? 'this agent'} to work in.`}
          </div>
        )}
      </form>
    </>
  );
}
