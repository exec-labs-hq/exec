import type { ReactNode, RefObject } from 'react';

export interface WorkspaceScreenPane {
  id: string;
  renderTabStrip: () => ReactNode;
  renderContent: () => ReactNode;
}

export interface WorkspaceScreenSplit {
  side: 'left' | 'right';
  containerRef: RefObject<HTMLDivElement | null>;
  gridTemplateColumns: string | null;
  primary: WorkspaceScreenPane;
  secondary: WorkspaceScreenPane;
  renderPrimaryChrome: () => ReactNode;
  renderDivider: () => ReactNode;
}

export interface WorkspaceScreenProps {
  isLive: boolean;
  activeThreadId: string | undefined;
  activeTaskConversationId: string | null;
  hasActiveThread: boolean;
  activeWorkspaceTabId: string | null;
  split: WorkspaceScreenSplit | null;
  renderTaskChat: (conversationId: string) => ReactNode;
  renderActiveWorkspaceTab: () => ReactNode;
  renderEmptyWorkspace: () => ReactNode;
  renderErrorBoundary: (resetKeys: readonly unknown[], content: ReactNode) => ReactNode;
}

/**
 * Mounts the live workspace canvas. Root-owned slots retain all tab, task,
 * and document behavior while this screen preserves the split layout contract.
 */
export function WorkspaceScreen({
  isLive,
  activeThreadId,
  activeTaskConversationId,
  hasActiveThread,
  activeWorkspaceTabId,
  split,
  renderTaskChat,
  renderActiveWorkspaceTab,
  renderEmptyWorkspace,
  renderErrorBoundary,
}: WorkspaceScreenProps): React.JSX.Element {
  const standardCanvas = activeTaskConversationId
    ? renderTaskChat(activeTaskConversationId)
    : !hasActiveThread
      ? (
          <div className="flex h-full items-center justify-center px-6 text-center">
            <p className="text-[13px] text-muted-foreground">
              Choose an agent below and send a task to begin.
            </p>
          </div>
        )
      : activeWorkspaceTabId !== null
        ? renderActiveWorkspaceTab()
        : renderEmptyWorkspace();

  return (
    <section className="min-h-0 flex-1 overflow-hidden" hidden={!isLive}>
      {split && !activeTaskConversationId ? (
        <div
          ref={split.containerRef}
          className="grid h-full min-w-0 grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)]"
          style={split.gridTemplateColumns === null
            ? undefined
            : { gridTemplateColumns: split.gridTemplateColumns }}
        >
          {split.side === 'left' && (
            <WorkspaceScreenPane
              ariaLabel="Left workspace split"
              pane={split.secondary}
              activeThreadId={activeThreadId}
              renderErrorBoundary={renderErrorBoundary}
            />
          )}
          {split.side === 'left' && split.renderDivider()}
          <WorkspaceScreenPane
            ariaLabel="Main workspace split"
            pane={split.primary}
            chrome={split.renderPrimaryChrome()}
            activeThreadId={activeThreadId}
            renderErrorBoundary={renderErrorBoundary}
          />
          {split.side === 'right' && (
            <>
              {split.renderDivider()}
              <WorkspaceScreenPane
                ariaLabel="Right workspace split"
                pane={split.secondary}
                activeThreadId={activeThreadId}
                renderErrorBoundary={renderErrorBoundary}
              />
            </>
          )}
        </div>
      ) : renderErrorBoundary(
        [activeThreadId, activeWorkspaceTabId ?? 'empty-workspace'],
        standardCanvas,
      )}
    </section>
  );
}

function WorkspaceScreenPane({
  ariaLabel,
  pane,
  chrome,
  activeThreadId,
  renderErrorBoundary,
}: {
  ariaLabel: string;
  pane: WorkspaceScreenPane;
  chrome?: ReactNode;
  activeThreadId: string | undefined;
  renderErrorBoundary: WorkspaceScreenProps['renderErrorBoundary'];
}): React.JSX.Element {
  return (
    <section aria-label={ariaLabel} className="flex min-h-0 min-w-0 flex-col overflow-hidden">
      {pane.renderTabStrip()}
      {chrome}
      <div className="min-h-0 flex-1 overflow-hidden">
        {renderErrorBoundary([activeThreadId, pane.id], pane.renderContent())}
      </div>
    </section>
  );
}
