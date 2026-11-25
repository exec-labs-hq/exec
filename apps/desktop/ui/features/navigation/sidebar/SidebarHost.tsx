import { memo, useEffect, useState } from 'react';
import { RailResizeHandle } from '../../../components/layout/RailResizeHandle.js';
import { useOptionalOrchestration } from '../../orchestration/public.js';
import { PersonalBotIdentityDialog, useBotCreation } from '../../tasks/public.js';
import { ExecCommandPalette } from '../command-palette/ExecCommandPalette.js';
import type { SidebarProps } from './model.js';
import { splitBots } from './model/bot-rows.js';
import { SidebarAccountButton } from './SidebarAccountButton.js';
import { SidebarCollapsedAccount } from './SidebarCollapsedAccount.js';
import { SidebarCollapsedBotsRail } from './SidebarCollapsedBotsRail.js';
import { SidebarCollapsedPanelActions } from './SidebarCollapsedPanelActions.js';
import { SidebarParallelAgentsPill } from './SidebarParallelAgentsPill.js';
import { SidebarPrimaryActions } from './SidebarPrimaryActions.js';
import { SidebarRepositoryPanel } from './SidebarRepositoryPanel.js';
import { SidebarSettingsBody } from './SidebarSettingsBody.js';
import { SidebarTasksPanel } from './SidebarTasksPanel.js';
import { useSidebarController } from './useSidebarController.js';
import { useThreadSessions } from './useThreadSessions.js';

/** Final Console rail composition with a persistent voice + account footer across workspace and Settings. */
export const SidebarHost = memo(function SidebarHost(props: SidebarProps): React.JSX.Element {
  const createBot = useBotCreation();
  const navigatePalette = (target: string) => (target === 'new' && createBot ? createBot('sidebar') : props.onNavigate(target));
  const controller = useSidebarController(props);
  const { activeParallelCount } = useThreadSessions(props.activeThreadId);
  const orchestration = useOptionalOrchestration();
  const collapsed = props.collapsed === true;
  const { bots, earlier } = splitBots(props.taskState.tasks);
  const [editing, setEditing] = useState<{ accountId: string; conversationId: string } | null>(null);
  useEffect(() => { setEditing(null); }, [props.accountId]);
  const editBot = props.onEditBot ?? (props.accountId ? (conversationId: string) => setEditing({ accountId: props.accountId!, conversationId }) : undefined);
  const { onExpand } = props;
  const onLiveSurface = props.activePage === '' || props.activePage === 'live';
  const activeEarlier = earlier.some((task) => task.conversationId === props.activeTaskConversationId);
  const activeBot = onLiveSurface && props.activeTaskConversationId !== null && !activeEarlier;
  const activePanel = props.activeTaskConversationId ? (activeEarlier ? 'tasks' : null) : (props.activeThreadId ? 'projects' : null);

  return (
    <aside className="sidebar relative min-w-0 overflow-hidden bg-sidebar">
      <div
        className={`flex h-full min-h-0 flex-col gap-2 pb-1 pt-2 ${collapsed ? 'px-2' : 'px-3'}`}
        style={{ width: collapsed ? 'var(--col-side-collapsed)' : `var(--rail-left-visible, ${props.width}px)` }}
      >
        <ExecCommandPalette
          isOpen={controller.paletteOpen}
          onOpenChange={controller.setPaletteOpen}
          onNavigate={navigatePalette}
          onOpenTask={props.onOpenTask}
          onStartRepositoryWork={controller.startRepositoryWork}
          taskState={props.taskState}
          workspace={props.workspace}
        />
        {props.settings ? (
          <SidebarSettingsBody settings={props.settings} collapsed={collapsed} />
        ) : (
          <>
            <SidebarPrimaryActions
              activePage={props.activePage}
              attentionCount={controller.attentionCount}
              collapsed={collapsed}
              inboxActive={props.shortcuts?.inboxActive}
              memoryAttentionCount={controller.memoryAttentionCount}
              onNavigate={props.onNavigate}
              onOpenInbox={props.shortcuts?.onOpenInbox}
              onOpenSearch={() => controller.setPaletteOpen(true)}
              searchOpen={controller.paletteOpen}
            />
            {collapsed ? (
              <>
                {onExpand && <SidebarCollapsedPanelActions active={activePanel} onExpand={onExpand} setPanels={controller.setPanels} showEarlierTasks={earlier.length > 0} />}
                <SidebarCollapsedBotsRail
                  bots={bots}
                  active={activeBot}
                  onExpand={onExpand && (() => {
                    controller.setPanels({ repositoriesCollapsed: true, tasksCollapsed: false });
                    onExpand();
                  })}
                  onNewBot={() => (createBot ? createBot('sidebar') : props.onNavigate('new'))}
                />
              </>
            ) : (
              <div className="-mx-3 mt-2 flex min-h-0 flex-1 flex-col gap-2 overflow-hidden border-t border-border px-3 pt-2">
                <SidebarRepositoryPanel
                  activeThreadId={props.activeThreadId}
                  onDeleteRepository={props.onDeleteRepository}
                  onOpenLoopRun={props.onOpenLoopRun}
                  onOpenOrchestrationConversation={props.onOpenOrchestrationConversation}
                  onOpenSearch={() => controller.setPaletteOpen(true)}
                  onRemoveThread={props.onRemoveThread}
                  onRepositoryAction={props.onRepositoryAction}
                  openRepositoryTarget={controller.openRepositoryTarget}
                  panels={controller.panels}
                  repositoryMenuAnchor={controller.repositoryMenuAnchor}
                  repositoryMenuOpen={controller.repositoryMenuOpen}
                  setPanels={controller.setPanels}
                  setRepositoryMenuOpen={controller.setRepositoryMenuOpen}
                  startRepositoryWork={controller.startRepositoryWork}
                  workspace={props.workspace}
                />
                <SidebarTasksPanel
                  activeTaskConversationId={props.activeTaskConversationId}
                  onArchiveTask={props.onArchiveTask}
                  onEditBot={editBot}
                  onLoadMoreTasks={props.onLoadMoreTasks}
                  onNavigate={props.onNavigate}
                  onCreateBot={createBot ? () => createBot('sidebar') : undefined}
                  onOpenTask={props.onOpenTask}
                  panels={controller.panels}
                  setPanels={controller.setPanels}
                  taskState={props.taskState}
                />
              </div>
            )}
          </>
        )}
        {collapsed ? (
          <div className="mt-auto flex shrink-0 flex-col items-center gap-2">
            <div id="sidebar-voice-dock" data-sidebar-voice-dock="collapsed" className="w-full empty:hidden" />
            <SidebarCollapsedAccount onOpenSettings={() => props.onNavigate('settings')} shortcuts={props.shortcuts} />
          </div>
        ) : (
          <div className="mt-auto flex shrink-0 flex-col gap-1.5 pt-1">
            <div id="sidebar-voice-dock" data-sidebar-voice-dock="expanded" className="empty:hidden" />
            <SidebarParallelAgentsPill
              activeCount={activeParallelCount}
              onOpen={() => {
                if (!props.activeThreadId) return;
                orchestration?.requestAgentsPanel(props.activeThreadId);
                props.onNavigate(`thread:${props.activeThreadId}`);
              }}
            />
            <SidebarAccountButton onOpenSettings={() => props.onNavigate('settings')} shortcuts={props.shortcuts} />
          </div>
        )}
      </div>
      {editing && editing.accountId === props.accountId && (
        <PersonalBotIdentityDialog
          key={`${editing.accountId}:${editing.conversationId}`}
          accountId={editing.accountId}
          conversationId={editing.conversationId}
          onSaved={() => props.onBotIdentitySaved?.()}
          onClose={() => setEditing(null)}
        />
      )}
      {!collapsed && <RailResizeHandle side="left" label="Resize sidebar" width={props.width} onResizeWidth={props.onResizeWidth} />}
    </aside>
  );
});
