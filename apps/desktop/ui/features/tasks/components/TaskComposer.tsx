import type { HarnessModel, SessionReadyResult } from '../../../../../../packages/core/src/harness-host/protocol.js';

import { HarnessComposer } from '../../conversations/composer/components/public.js';
import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { SessionTargetRequest } from '../../conversations/model/session-target.js';
import type { HarnessComposerProps, HomeWorkMode } from '../../conversations/composer/model/contracts.js';
import { useConversationSwarm } from '../../orchestration/public.js';

export interface TaskComposerHomeEntry {
  options: NonNullable<HarnessComposerProps['repositoryOptions']>;
  selectedRepositoryId: string | null;
  /** The bot Home sends to while no project is chosen. */
  selectedBotId: string | null;
  focusRequest: number;
  agent: { harnessId: string | null; modelId: string | null };
  onChange: NonNullable<HarnessComposerProps['onRepositoryChange']>;
  onCapture: NonNullable<HarnessComposerProps['onCapture']>;
  onCaptureBot?: NonNullable<HarnessComposerProps['onCaptureBot']>;
  workMode: HomeWorkMode;
  onWorkModeChange: NonNullable<HarnessComposerProps['onHomeWorkModeChange']>;
  onAgentChange: NonNullable<HarnessComposerProps['onSelectionChange']>;
  terminalAgents: NonNullable<HarnessComposerProps['terminalAgents']>;
  onTerminalAgentChange: NonNullable<HarnessComposerProps['onTerminalAgentChange']>;
}

interface PromptHandoff extends Pick<HarnessComposerProps, 'onDraftRequestHandled' | 'focusRequest'> {
  accountId: string | null;
  layout: 'home' | 'docked';
  draftRequest: NonNullable<HarnessComposerProps['draftRequest']>;
}

export interface TaskComposerRuntimeProps {
  /** Signed-in account that owns the Swarm draft; null means signed out. */
  accountId: string | null;
  activeTaskConversationId: string | null;
  activeTaskPurpose?: 'personal' | null;
  activeTaskSnapshot: HarnessConversationSnapshot | undefined;
  activeTaskReady: SessionReadyResult | undefined;
  activeTaskConversationState: string | undefined;
  storageStalled: boolean;
  onLoadModels: (harnessId: string) => Promise<HarnessModel[]>;
  onEnsureTaskSession: (
    request: SessionTargetRequest,
    reuseActiveConversation: boolean,
  ) => Promise<SessionReadyResult>;
  onSubmitText: HarnessComposerProps['onSubmitText'];
  onInvokeCommand: HarnessComposerProps['onInvokeCommand'];
  onInterrupt: HarnessComposerProps['onInterrupt'];
  onOpenAgentSettings: () => void;
  onEngineChange?: HarnessComposerProps['onEngineChange'];
  voice?: HarnessComposerProps['voice'];
  workspaceSelector?: HarnessComposerProps['workspaceSelector'];
  promptHandoff?: PromptHandoff | undefined;
  /** The agent a fork chose for the next new task. The person can still change it in the composer. */
  preferredHarnessId?: string | null;
  /** Removable chips the person attached (for example Ask about this). They send only with the person's own Send. */
  contextItems?: HarnessComposerProps['contextItems'];
  onRemoveContextItem?: HarnessComposerProps['onRemoveContextItem'];
  onContextCleared?: HarnessComposerProps['onContextCleared'];
  onContextConsumed?: HarnessComposerProps['onContextConsumed'];
}

export interface TaskComposerProps extends TaskComposerRuntimeProps,
  Pick<HarnessComposerProps, 'fenceKey' | 'draftContextId' | 'draftRequest' | 'onDraftRequestHandled' | 'submitRequest' | 'onSubmitRequestHandled'> {
  layout: 'home' | 'docked';
  editor?: boolean;
  reuseActiveConversation: boolean;
  homeEntry?: TaskComposerHomeEntry;
  focusRequest?: number;
}

const unavailableEngineChange: NonNullable<HarnessComposerProps['onEngineChange']> = async () => {
  throw Object.assign(new Error('Bot identity is loading.'), { code: 'bot_identity_loading' });
};

/**
 * Adapts root-owned Task runtime actions to the canonical Composer. A docked
 * task keeps its active conversation, while Home retains its capture-only
 * repository workflow.
 */
export function TaskComposer({
  layout,
  editor = false,
  reuseActiveConversation,
  homeEntry,
  focusRequest,
  fenceKey,
  draftContextId,
  draftRequest,
  onDraftRequestHandled,
  submitRequest,
  onSubmitRequestHandled,
  accountId,
  activeTaskConversationId,
  activeTaskPurpose,
  activeTaskSnapshot,
  activeTaskReady,
  activeTaskConversationState,
  storageStalled,
  onLoadModels,
  onEnsureTaskSession,
  onSubmitText,
  onInvokeCommand,
  onInterrupt,
  onOpenAgentSettings,
  onEngineChange,
  voice,
  workspaceSelector,
  promptHandoff,
  preferredHarnessId = null,
  contextItems,
  onRemoveContextItem,
  onContextCleared,
  onContextConsumed,
}: TaskComposerProps): React.JSX.Element {
  const readOnly = reuseActiveConversation && activeTaskSnapshot?.readOnly === true;
  const capturesRepositoryWork = homeEntry?.selectedRepositoryId != null;
  const capturesBot = homeEntry?.selectedBotId != null;
  const legacyTaskId = reuseActiveConversation && activeTaskPurpose === null && !readOnly
    ? activeTaskConversationId : null;
  const offersSwarm = (capturesRepositoryWork && !readOnly) || legacyTaskId !== null;
  const swarm = useConversationSwarm(legacyTaskId, offersSwarm ? accountId : null);
  const activeHarnessId = reuseActiveConversation
    ? activeTaskSnapshot?.binding.harnessId ?? activeTaskReady?.binding.harnessId ?? null
    : layout === 'home'
      ? homeEntry?.agent.harnessId ?? null
      : preferredHarnessId;
  const activeModelId = reuseActiveConversation
    ? activeTaskSnapshot ? activeTaskSnapshot.binding.selectedModelId : activeTaskReady?.binding.modelId ?? null
    : layout === 'home'
      ? homeEntry?.agent.modelId ?? null
      : null;
  // Home work never starts a session here: a project capture opens the approach decision and a bot
  // capture opens that bot's chat. Every chat belongs to a bot, so with neither there is nowhere to send.
  const hasActiveTaskConversation = reuseActiveConversation && activeTaskConversationId !== null;
  const contextId = layout === 'home' ? 'home' : hasActiveTaskConversation ? activeTaskConversationId : null;
  const handoff = contextId !== null && promptHandoff?.layout === layout && promptHandoff.draftRequest.targetTabId === contextId
    && promptHandoff.accountId === accountId ? promptHandoff : undefined;

  return (
    <HarnessComposer
      swarm={offersSwarm ? swarm : undefined}
      layout={layout}
      density={editor ? 'compact' : undefined}
      placeholder={editor ? 'Ask about this video…' : 'What would you like to do?'}
      workspaceSelector={editor ? undefined : workspaceSelector}
      isSubmitDisabled={Boolean(workspaceSelector) && !reuseActiveConversation && !capturesRepositoryWork && !capturesBot}
      activeHarnessId={activeHarnessId}
      activeModelId={activeModelId}
      activeConversationId={reuseActiveConversation ? activeTaskConversationId : null}
      onEngineChange={reuseActiveConversation && activeTaskPurpose !== null
        ? activeTaskPurpose === 'personal' ? onEngineChange ?? unavailableEngineChange : unavailableEngineChange
        : undefined}
      engineChangeScope={accountId}
      isWorking={hasActiveTaskConversation
        && ['working', 'creating'].includes(activeTaskConversationState ?? '')}
      isUnavailable={readOnly || (!reuseActiveConversation && !capturesRepositoryWork && !capturesBot) || storageStalled || (hasActiveTaskConversation
        && ((!activeTaskSnapshot && !activeTaskReady) || activeTaskConversationState === 'quarantined'))}
      onLoadModels={onLoadModels}
      onEnsureSession={(request) => onEnsureTaskSession(request, reuseActiveConversation)}
      onSubmitText={onSubmitText}
      onInvokeCommand={onInvokeCommand}
      onInterrupt={onInterrupt}
      repositoryOptions={homeEntry?.options}
      selectedRepositoryId={homeEntry?.selectedRepositoryId ?? null}
      focusRequest={handoff?.focusRequest ?? homeEntry?.focusRequest ?? focusRequest}
      fenceKey={fenceKey}
      draftContextId={handoff || layout === 'home' ? contextId : draftContextId}
      draftRequest={handoff?.draftRequest ?? draftRequest}
      onDraftRequestHandled={handoff?.onDraftRequestHandled ?? onDraftRequestHandled}
      submitRequest={submitRequest}
      onSubmitRequestHandled={onSubmitRequestHandled}
      onRepositoryChange={homeEntry?.onChange}
      onCapture={homeEntry?.onCapture}
      onCaptureBot={homeEntry?.onCaptureBot}
      homeWorkMode={homeEntry?.workMode}
      onHomeWorkModeChange={homeEntry?.onWorkModeChange}
      onSelectionChange={homeEntry?.onAgentChange}
      terminalAgents={homeEntry?.terminalAgents}
      onTerminalAgentChange={homeEntry?.onTerminalAgentChange}
      onOpenAgentSettings={onOpenAgentSettings}
      voice={voice}
      contextItems={contextItems}
      onRemoveContextItem={onRemoveContextItem}
      onContextCleared={onContextCleared}
      onContextConsumed={onContextConsumed}
    />
  );
}
