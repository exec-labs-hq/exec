import type { ComponentProps, ReactNode, RefObject } from 'react';

import { WorkspaceComposerDock } from '../../../features/workspace/public.js';
import { TaskComposer, type TaskComposerRuntimeProps } from '../../../features/tasks/public.js';
import { ComposerOperationStrip, HarnessComposer } from '../../../features/conversations/public.js';

type HarnessComposerProps = ComponentProps<typeof HarnessComposer>;

export interface ConsoleComposerSurfaceProps {
  active: boolean;
  dockRef: RefObject<HTMLDivElement | null>;
  dockInsets: { left: number; right: number } | null;
  hasTaskConversation: boolean;
  hasActiveThread: boolean;
  task: {
    runtime: TaskComposerRuntimeProps;
  };
  conversation: HarnessComposerProps;
  editorChat?: ComponentProps<typeof WorkspaceComposerDock>['editorChat'];
  taskTranscript?: ReactNode;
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
  hasTaskConversation,
  hasActiveThread,
  task,
  conversation,
  taskPanel,
  taskTranscript,
  editorChat,
}: ConsoleComposerSurfaceProps): React.JSX.Element {
  const fenceKey = editorChat?.projectId ?? null;
  return (
    <WorkspaceComposerDock
      active={active}
      editorChat={editorChat}
      taskTranscript={taskTranscript}
      editorChatFocusRequest={conversation.focusRequest}
      presentation={hasTaskConversation ? taskPanel : undefined}
      dockRef={dockRef}
      dockInsets={dockInsets}
      taskOrNoThread={hasTaskConversation || !hasActiveThread}
      hasDocument={conversation.documentTarget != null}
      renderTaskSurface={() => (
        <>
          {/* A running document or Canvas request keeps its progress and decisions in every composer. */}
          <ComposerOperationStrip status={conversation.operationStatus ?? null} />
          <TaskComposer
            {...task.runtime}
            layout="docked"
            editor={Boolean(editorChat?.bot)}
            reuseActiveConversation={hasTaskConversation}
            fenceKey={fenceKey}
            focusRequest={conversation.focusRequest}
            draftContextId={conversation.draftContextId}
            draftRequest={conversation.draftRequest}
            onDraftRequestHandled={conversation.onDraftRequestHandled}
            submitRequest={conversation.submitRequest}
            onSubmitRequestHandled={conversation.onSubmitRequestHandled}
          />
        </>
      )}
      renderDocumentSurface={() => <HarnessComposer {...conversation} fenceKey={fenceKey} />}
      renderConversationSurface={() => <HarnessComposer {...conversation} fenceKey={fenceKey} />}
    />
  );
}
