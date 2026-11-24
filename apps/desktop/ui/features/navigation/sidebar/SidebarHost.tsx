import { useEffect, useState } from 'react';
import { PersonalBotIdentityDialog, useBotCreation } from '../../tasks/public.js';
import { ExecCommandPalette } from '../command-palette/ExecCommandPalette.js';
import { Icon } from '@astryxdesign/core/Icon';
import { RAIL_WIDTH } from '../../../components/layout/rail-width.js';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { SettingsGlyph } from '../../../components/icons/index.js';
import { SidebarCollapsedPanelActions } from './SidebarCollapsedPanelActions.js';
import { SidebarAccountButton } from './SidebarAccountButton.js';
import { SidebarParallelAgentsPill } from './SidebarParallelAgentsPill.js';
import { useThreadSessions } from './useThreadSessions.js';
import { useOptionalOrchestration } from '../../orchestration/public.js';
import { SidebarPrimaryActions } from './SidebarPrimaryActions.js';
import { SidebarRepositoryPanel } from './SidebarRepositoryPanel.js';
import { SidebarTasksPanel } from './SidebarTasksPanel.js';
import { SidebarCollapsedBotsRail } from './SidebarCollapsedBotsRail.js';
import { splitBots } from './model/bot-rows.js';
import { ACTION_ROW_COLLAPSED, type SidebarProps } from './model.js';
import { useSidebarController } from './useSidebarController.js';

/** Final Console rail composition, retaining the legacy Sidebar prop contract. */
export function SidebarHost(props: SidebarProps): React.JSX.Element {
  const createBot = useBotCreation();
  // Only the palette labels `new` as New bot; Home retains the shell's new-work reset.
  const navigatePalette = (target: string) => target === 'new' && createBot ? createBot('sidebar') : props.onNavigate(target);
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
  const activeEarlier = earlier.some(task => task.conversationId === props.activeTaskConversationId);
  const activeBot = onLiveSurface && props.activeTaskConversationId !== null && !activeEarlier;
  const activePanel = props.activeTaskConversationId ? activeEarlier ? 'tasks' : null : props.activeThreadId ? 'projects' : null;
  return (
    <aside className="sidebar relative min-w-0 overflow-hidden bg-sidebar">
      <div
        className={`flex h-full min-h-0 flex-col gap-2 pb-2.5 pt-2 ${collapsed ? 'px-2' : 'px-3'}`}
        style={{ width: collapsed ? 'var(--col-side-collapsed)' : `var(--sidebar-width, ${props.width}px)` }}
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
        <SidebarPrimaryActions
          activePage={props.activePage}
          attentionCount={controller.attentionCount}
          collapsed={collapsed}
          memoryAttentionCount={controller.memoryAttentionCount}
          onNavigate={props.onNavigate}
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
              onNewBot={() => createBot ? createBot('sidebar') : props.onNavigate('new')}
            />
            <div className="-mx-2 mt-auto flex shrink-0 flex-col items-center gap-2">
              <div id="sidebar-voice-dock" data-sidebar-voice-dock="collapsed" className="w-full border-y border-border py-2.5 empty:hidden" />
              <Tooltip content="Settings" placement="end" hasHoverIndication={false}>
                <button
                  type="button"
                  className={ACTION_ROW_COLLAPSED}
                  aria-label="Settings"
                  onClick={() => props.onNavigate('settings')}
                >
                  <Icon icon={SettingsGlyph} size="sm" color="inherit" />
                </button>
              </Tooltip>
            </div>
          </>
        ) : (
          <>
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
            <div className="-mx-3 flex flex-col gap-1.5 border-t border-border px-3 pt-2">
              <div id="sidebar-voice-dock" data-sidebar-voice-dock="expanded" className="-mx-3 border-b border-border px-3 pb-2 empty:hidden" />
              <SidebarParallelAgentsPill
                activeCount={activeParallelCount}
                onOpen={() => {
                  if (!props.activeThreadId) return;
                  orchestration?.requestAgentsPanel(props.activeThreadId);
                  props.onNavigate(`thread:${props.activeThreadId}`);
                }}
              />
              <div className="flex items-center gap-1"><SidebarAccountButton onOpenSettings={() => props.onNavigate('settings')} /></div>
            </div>
          </>
        )}
      </div>
      {editing && editing.accountId === props.accountId && <PersonalBotIdentityDialog
        key={`${editing.accountId}:${editing.conversationId}`}
        accountId={editing.accountId} conversationId={editing.conversationId}
        onSaved={() => props.onBotIdentitySaved?.()} onClose={() => setEditing(null)}
      />}
      {!collapsed && <div
        role="separator"
        aria-label="Resize sidebar"
        aria-orientation="vertical"
        aria-valuemin={RAIL_WIDTH.min}
        aria-valuemax={RAIL_WIDTH.max}
        aria-valuenow={Math.round(props.width)}
        tabIndex={0}
        onPointerDown={controller.startWidthDrag}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const delta = event.key === 'ArrowRight' ? 8 : -8;
          props.onResizeWidth(Math.min(RAIL_WIDTH.max, Math.max(RAIL_WIDTH.min, props.width + delta)));
        }}
        className="absolute right-0 top-0 z-20 h-full w-1.5 cursor-col-resize outline-none after:absolute after:content-[''] after:inset-y-0 after:left-1/2 after:w-[3px] after:-translate-x-1/2 after:bg-transparent after:transition-colors hover:after:bg-primary/40 focus-visible:after:bg-primary/50"
      />}
    </aside>
  );
}
