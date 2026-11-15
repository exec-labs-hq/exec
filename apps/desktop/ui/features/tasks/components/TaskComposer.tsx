import type { HarnessModel, SessionReadyResult } from '../../../../../../packages/core/src/harness-host/protocol.js';

import { HarnessComposer } from '../../conversations/composer/components/public.js';
import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { SessionTargetRequest } from '../../conversations/model/session-target.js';
import type { HarnessComposerProps, HomeWorkMode } from '../../conversations/composer/model/contracts.js';
import { useConversationSwarm } from '../../orchestration/public.js';

export interface TaskComposerHomeEntry {
  options: NonNullable<HarnessComposerProps['repositoryOptions']>;
  selectedRepositoryId: string | null;
  focusRequest: number;
  agent: { harnessId: string | null; modelId: string | null };
  onChange: NonNullable<HarnessComposerProps['onRepositoryChange']>;
  onCapture: NonNullable<HarnessComposerProps['onCapture']>;
  workMode: HomeWorkMode;
  onWorkModeChange: NonNullable<HarnessComposerProps['onHomeWorkModeChange']>;
  onAgentChange: NonNullable<HarnessComposerProps['onSelectionChange']>;
  terminalAgents: NonNullable<HarnessComposerProps['terminalAgents']>;
  onTerminalAgentChange: NonNullable<HarnessComposerProps['onTerminalAgentChange']>;
}

export interface TaskComposerRuntimeProps {
  /** Signed-in account that owns the Swarm draft; null means signed out. */
  accountId: string | null;
  activeTaskConversationId: string | null;
  activeTaskSnapshot: HarnessConversationSnapshot | undefined;
  activeTaskReady: SessionReadyResult | undefined;
  activeTaskConversationState: string | undefined;
  storageStalled: boolean;
  onLoadModels: (scopeId: string | null, harnessId: string) => Promise<HarnessModel[]>;
  onEnsureTaskSession: (
    scopeId: string | null,
    request: SessionTargetRequest,
    reuseActiveConversation: boolean,
  ) => Promise<SessionReadyResult>;
  onSubmitText: HarnessComposerProps['onSubmitText'];
  onInvokeCommand: HarnessComposerProps['onInvokeCommand'];
  onInterrupt: HarnessComposerProps['onInterrupt'];
  onOpenAgentSettings: () => void;
  voice?: HarnessComposerProps['voice'];
  /** The agent a fork chose for the next new task. The person can still change it in the composer. */
  preferredHarnessId?: string | null;
  /** Removable chips the person attached (for example Ask about this). They send only with the person's own Send. */
  contextItems?: HarnessComposerProps['contextItems'];
  onRemoveContextItem?: HarnessComposerProps['onRemoveContextItem'];
  onContextCleared?: HarnessComposerProps['onContextCleared'];
  onContextConsumed?: HarnessComposerProps['onContextConsumed'];
}

export interface TaskComposerProps extends TaskComposerRuntimeProps,
  Pick<HarnessComposerProps, 'draftContextId' | 'draftRequest' | 'onDraftRequestHandled' | 'submitRequest' | 'onSubmitRequestHandled'> {
  scopeId: string | null;
  layout: 'home' | 'docked';
  reuseActiveConversation: boolean;
  homeEntry?: TaskComposerHomeEntry;
  focusRequest?: number;
}

/**
 * Adapts root-owned Task runtime actions to the canonical Composer. A docked
 * task keeps its active conversation, while Home retains its capture-only
 * repository workflow.
 */
export function TaskComposer({
  scopeId,
  layout,
  reuseActiveConversation,
  homeEntry,
  focusRequest,
  draftContextId,
  draftRequest,
  onDraftRequestHandled,
  submitRequest,
  onSubmitRequestHandled,
  accountId,
  activeTaskConversationId,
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
  voice,
  preferredHarnessId = null,
  contextItems,
  onRemoveContextItem,
  onContextCleared,
  onContextConsumed,
}: TaskComposerProps): React.JSX.Element {
  const readOnly = reuseActiveConversation && activeTaskSnapshot?.readOnly === true;
  const swarm = useConversationSwarm(
    reuseActiveConversation && !readOnly ? activeTaskConversationId : null,
    accountId,
  );
  const activeHarnessId = reuseActiveConversation
    ? activeTaskSnapshot?.binding.harnessId ?? activeTaskReady?.binding.harnessId ?? null
    : layout === 'home'
      ? homeEntry?.agent.harnessId ?? null
      : preferredHarnessId;
  const activeModelId = reuseActiveConversation
    ? activeTaskSnapshot?.binding.selectedModelId ?? activeTaskReady?.binding.modelId ?? null
    : layout === 'home'
      ? homeEntry?.agent.modelId ?? null
      : null;
  // Repository-backed Home work does not need a Task scope because its Send
  // action only captures the outcome and opens the approach decision. A
  // standalone Task still must wait for its scope before it can create a
  // harness session.
  const capturesRepositoryWork = homeEntry?.selectedRepositoryId != null;
  const hasActiveTaskConversation = reuseActiveConversation && activeTaskConversationId !== null;

  return (
    <HarnessComposer
      swarm={readOnly ? undefined : swarm}
      layout={layout}
      placeholder="What would you like to do?"
      activeHarnessId={activeHarnessId}
      activeModelId={activeModelId}
      activeConversationId={reuseActiveConversation ? activeTaskConversationId : null}
      isWorking={hasActiveTaskConversation
        && ['working', 'creating'].includes(activeTaskConversationState ?? '')}
      isUnavailable={readOnly || (!scopeId && !capturesRepositoryWork) || storageStalled || (hasActiveTaskConversation
        && ((!activeTaskSnapshot && !activeTaskReady) || activeTaskConversationState === 'quarantined'))}
      onLoadModels={(harnessId) => onLoadModels(scopeId, harnessId)}
      onEnsureSession={(request) => onEnsureTaskSession(scopeId, request, reuseActiveConversation)}
      onSubmitText={onSubmitText}
      onInvokeCommand={onInvokeCommand}
      onInterrupt={onInterrupt}
      repositoryOptions={homeEntry?.options}
      selectedRepositoryId={homeEntry?.selectedRepositoryId ?? null}
      focusRequest={homeEntry?.focusRequest ?? focusRequest}
      draftContextId={draftContextId}
      draftRequest={draftRequest}
      onDraftRequestHandled={onDraftRequestHandled}
      submitRequest={submitRequest}
      onSubmitRequestHandled={onSubmitRequestHandled}
      onRepositoryChange={homeEntry?.onChange}
      onCapture={homeEntry?.onCapture}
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
