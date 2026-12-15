import type { HarnessModel, SessionReadyResult } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { ModeToggleItem } from '../../../../components/ModeToggle.js';
import { LoopGlyph, PlanGlyph, TaskConversationGlyph } from '../../../../components/icons/index.js';
import type {
  ComposerContextItem,
  ComposerSendFailure,
  ComposerSubmitRequest,
} from './context.js';

export type { ComposerContextItem, ComposerSendFailure, ComposerSubmitRequest };
import type { PromptPastedTextAttachment } from '../attachments/public.js';
import type {
  PromptDestinationOptions,
  PromptTerminalTabOption,
} from './prompt-destination.js';
import type { SessionTargetRequest } from '../../model/session-target.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import type { DocumentPromptTarget } from './document-target.js';
import type { ComposerOperationStatus } from './operation-status.js';
import type { ComposerDraftAck, ComposerDraftRequest } from './draft-request.js';
import type { ComposerMentionSource, ComposerSelectorAccessory, ComposerWorkspaceSelector, ComposerWorkspaceDraft, ComposerSwarmChoice, ComposerSwarmPort } from './composer-ports.js';

export interface RepositoryOption {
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

export const WORK_MODES = [
  { value: 'plan', label: 'Plan', glyph: PlanGlyph },
  { value: 'free-flow', label: 'Free flow', glyph: TaskConversationGlyph },
  { value: 'loop', label: 'Loop', glyph: LoopGlyph },
] as const satisfies ReadonlyArray<ModeToggleItem<HomeWorkMode>>;

export interface HarnessComposerProps {
  documentTarget?: DocumentPromptTarget | null;
  /** The Canvas in focus. It routes nothing: a message always goes to the chat. Only prefill requests aimed at it are applied. */
  canvasContextTabId?: string | null;
  /** Identity of the chat or workspace draft when no document or Canvas is scoped. */
  draftContextId?: string | null;
  /** Optional surface identity (for example an embedded Editor dock) used to fence late completions and retries. */
  fenceKey?: string | null;
  /** Neutral extra picker rendered after the agent and model picker. */
  selectorAccessory?: ComposerSelectorAccessory | null;
  /** Cross-workspace destination selection, using the same exclusive menu state as Projects. */
  workspaceSelector?: ComposerWorkspaceSelector | undefined;
  /** Enables the `@` palette; absent, `@` stays literal text. */
  mentionSource?: ComposerMentionSource | null;
  /** One-shot prefill for the scoped target's draft; answered once through `onDraftRequestHandled`. */
  draftRequest?: ComposerDraftRequest | null;
  /** Return 'submit' to send an accepted transfer from this composer. */
  onDraftRequestHandled?: (ack: ComposerDraftAck) => void | 'submit';
  operationStatus?: ComposerOperationStatus | null;
  layout?: 'home' | 'docked';
  /** A composer embedded in a narrow panel. Its actions stay available without input focus. */
  density?: 'compact';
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
    swarm?: ComposerSwarmChoice,
  ) => void | boolean | Promise<void | boolean>;
  /** Transfers the unformatted draft to a bot that owns its agent and model. */
  onCaptureBot?: (draft: ComposerWorkspaceDraft) => Promise<boolean>;
  /** The repository-backed Home work mode. Plan is intentionally the default. */
  homeWorkMode?: HomeWorkMode;
  onHomeWorkModeChange?: (workMode: HomeWorkMode) => void;
  /** The chat's Swarm switch. Without it the prompt tools offer files only. */
  swarm?: ComposerSwarmPort;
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
  /** Native-owned engine changes that preserve a personal bot's conversation and history. */
  onEngineChange?: (conversationId: string, selection: { harnessId: string; modelId: string | null }) => Promise<void>;
  /** In-place engine update when keeping a bound project chat while switching coding agent or model. */
  onKeepChatEngineChange?: (conversationId: string, selection: { harnessId: string; modelId: string | null }) => Promise<void>;
  /** Invalidates pending engine UI when its account or other owning scope changes. */
  engineChangeScope?: string | null;
  /** The talk button, named for the voice in use. Absent when voice is off, which hides it. */
  voice?: {
    live: boolean;
    onToggle: () => void;
    onStartWithSession?: (prepare: () => Promise<SessionReadyResult | null>) => void;
    labels: { talk: string; end: string };
  };
  onOpenAgentSettings: () => void;
  repositoryOptions?: RepositoryOption[];
  selectedRepositoryId?: string | null;
  onRepositoryChange?: (repositoryId: string | null) => void;
  /** Explicit owning host ID for a docked conversation, or selected host ID on Home. */
  hostId?: string | null;
  selectedHostId?: string;
  onHostChange?: (hostId: string) => void;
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
