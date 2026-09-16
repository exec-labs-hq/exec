import type { ComponentProps, RefObject } from 'react';

import { WorkspaceComposerDock } from '../../../features/workspace/public.js';
import { TaskComposer, type TaskComposerRuntimeProps } from '../../../features/tasks/public.js';
import { HarnessComposer } from '../../../features/conversations/public.js';
import { MarkdownDocumentComposer } from '../../../features/workspace/public.js';
import { VoiceCluster } from '../../../features/voice/components/VoiceCluster.js';

type DocumentComposerProps = ComponentProps<typeof MarkdownDocumentComposer>;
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
  document: { id: string; props: DocumentComposerProps } | null;
  voice: VoiceClusterProps;
  isPlanActive: boolean;
  conversation: HarnessComposerProps;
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
  document,
  voice,
  isPlanActive,
  conversation,
}: ConsoleComposerSurfaceProps): React.JSX.Element {
  return (
    <WorkspaceComposerDock
      active={active}
      dockRef={dockRef}
      dockInsets={dockInsets}
      sidebarOpen={sidebarOpen}
      showRight={showRight}
      voiceMode={voiceMode}
      taskOrNoThread={hasTaskConversation || !hasActiveThread}
      hasDocument={document !== null}
      suppressConversation={isPlanActive}
      renderTaskSurface={() => (
        <TaskComposer
          {...task.runtime}
          scopeId={task.scopeId}
          layout="docked"
          reuseActiveConversation={hasTaskConversation}
        />
      )}
      renderDocumentSurface={() => document && (
        <MarkdownDocumentComposer key={document.id} {...document.props} />
      )}
      renderVoiceSurface={() => <VoiceCluster {...voice} />}
      renderConversationSurface={() => <HarnessComposer {...conversation} />}
    />
  );
}
