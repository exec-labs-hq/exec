import type { ComponentProps, RefObject } from 'react';

import { WorkspaceComposerDock } from '../../../features/workspace/public.js';
import { TaskComposer, type TaskComposerRuntimeProps } from '../../../features/tasks/public.js';
import { ComposerOperationStrip, HarnessComposer } from '../../../features/conversations/public.js';
import { VoiceCluster } from '../../../features/voice/components/VoiceCluster.js';

type VoiceClusterProps = ComponentProps<typeof VoiceCluster>;
type HarnessComposerProps = ComponentProps<typeof HarnessComposer>;

export interface ConsoleComposerSurfaceProps {
  active: boolean;
  dockRef: RefObject<HTMLDivElement | null>;
  dockInsets: { left: number; right: number } | null;
  sidebarOpen: boolean;
  showRight: boolean;
  voiceMode: boolean;
  hasTaskConversation: boolean;
  hasActiveThread: boolean;
  task: {
    scopeId: string | null;
    runtime: TaskComposerRuntimeProps;
  };
  voice: VoiceClusterProps;
  conversation: HarnessComposerProps;
  taskPanel?: { hidden: boolean; rightInset: number };
}

/**
 * Console composition chooses the one workspace composer mode. The dock owns
 * geometry; this adapter instantiates only the selected existing leaf.
 */
export function ConsoleComposerSurface({
  active,
  dockRef,
  dockInsets,
  sidebarOpen,
  showRight,
  voiceMode,
  hasTaskConversation,
  hasActiveThread,
  task,
  voice,
  conversation,
  taskPanel,
}: ConsoleComposerSurfaceProps): React.JSX.Element {
  return (
    <WorkspaceComposerDock
      active={active}
      presentation={hasTaskConversation ? taskPanel : undefined}
      dockRef={dockRef}
      dockInsets={dockInsets}
      sidebarOpen={sidebarOpen}
      showRight={showRight}
      voiceMode={voiceMode}
      taskOrNoThread={hasTaskConversation || !hasActiveThread}
      hasDocument={conversation.documentTarget != null}
      renderTaskSurface={() => (
        <>
          {/* A running document or Canvas request keeps its progress and decisions in every composer. */}
          <ComposerOperationStrip status={conversation.operationStatus ?? null} />
          <TaskComposer
            {...task.runtime}
            scopeId={task.scopeId}
            layout="docked"
            reuseActiveConversation={hasTaskConversation}
            focusRequest={conversation.focusRequest}
            draftContextId={conversation.draftContextId}
            draftRequest={conversation.draftRequest}
            onDraftRequestHandled={conversation.onDraftRequestHandled}
          />
        </>
      )}
      renderDocumentSurface={() => <HarnessComposer {...conversation} />}
      renderVoiceSurface={() => <VoiceCluster {...voice} />}
      renderConversationSurface={() => <HarnessComposer {...conversation} />}
    />
  );
}
