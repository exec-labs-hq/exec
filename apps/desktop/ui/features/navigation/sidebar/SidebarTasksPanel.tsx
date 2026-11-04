import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  NewGlyph,
  TaskConversationGlyph,
} from '../../../components/icons/index.js';
import { useOptionalOrchestration } from '../../orchestration/public.js';
import { archiveStopsWork } from './archiveStopsWork.js';
import { SidebarEmptyActionSlot } from './SidebarEmptyActionSlot.js';
import { SidebarTaskArchiveButton } from './SidebarTaskArchiveButton.js';
import {
  COLLAPSED_COUNT,
  PANEL_HEADER,
  PANEL_SECTION,
  type SidebarPanels,
  type SidebarProps,
} from './model.js';

/** The standalone task drawer, intentionally independent from workspace tabs. */
export function SidebarTasksPanel({
  activeTaskConversationId,
  onArchiveTask,
  onLoadMoreTasks,
  onNavigate,
  onOpenTask,
  panels,
  setPanels,
  taskState,
}: Pick<
  SidebarProps,
  | 'activeTaskConversationId'
  | 'onArchiveTask'
  | 'onLoadMoreTasks'
  | 'onNavigate'
  | 'onOpenTask'
  | 'taskState'
> & {
  panels: SidebarPanels;
  setPanels: React.Dispatch<React.SetStateAction<SidebarPanels>>;
}): React.JSX.Element {
  const orchestration = useOptionalOrchestration();
  const runs = orchestration && orchestration.runs?.length
    ? orchestration.runs
    : Array.from(orchestration?.runsByThread.values() ?? []);
  return (
    <section
      className={`${PANEL_SECTION} ${panels.tasksCollapsed ? 'max-h-7 min-h-7 grow-0 shrink-0 basis-auto grid-rows-[auto_0fr]' : 'max-h-full min-h-[92px] grow basis-0 grid-rows-[auto_1fr]'}`}
    >
      <div className="relative mb-1 flex h-6 items-center gap-1">
        <button
          type="button"
          className={`${PANEL_HEADER} flex-1`}
          aria-expanded={!panels.tasksCollapsed}
          aria-controls="sidebar-tasks"
          onClick={() =>
            setPanels((current) =>
              current.tasksCollapsed
                ? { repositoriesCollapsed: true, tasksCollapsed: false }
                : { ...current, tasksCollapsed: true },
            )
          }
        >
          <Icon
            icon={panels.tasksCollapsed ? ChevronRightGlyph : ChevronDownGlyph}
            size="xsm"
            color="inherit"
          />
          <span className="truncate">Tasks</span>
          {panels.tasksCollapsed && (
            <span className={COLLAPSED_COUNT}>{taskState.tasks.length}</span>
          )}
        </button>
        <Tooltip content="New task" hasHoverIndication={false}>
          <button
            type="button"
            className="ml-auto flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground"
            aria-label="New task"
            onClick={() => onNavigate('new')}
          >
            <Icon icon={NewGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
      </div>
      <div
        className={
          'min-h-0 overflow-hidden transition-opacity duration-(--duration-wake) ' +
          (panels.tasksCollapsed ? 'opacity-0' : 'opacity-100')
        }
      >
        <div
          id="sidebar-tasks"
          aria-hidden={panels.tasksCollapsed}
          inert={panels.tasksCollapsed}
          className="h-full min-h-0 overflow-x-hidden overflow-y-auto px-1.5 pb-1"
        >
          {taskState.tasks.length === 0 ? (
            <div className="mt-1">
              {/* No tasks yet. */}
              <SidebarEmptyActionSlot
                title={'New task'}
                description="Run a prompt or coding agent"
                ariaLabel="Create task"
                onClick={() => onNavigate('new')}
              />
            </div>
          ) : (
            taskState.tasks.map((task) => {
              const active = activeTaskConversationId === task.conversationId;
              return (
                <div
                  key={task.conversationId}
                  className={
                    'group/task flex w-full items-center rounded-sm ' +
                    (active ? 'bg-accent' : 'interactive-surface')
                  }
                >
                  <button
                    type="button"
                    onClick={() => onOpenTask(task.conversationId)}
                    className={
                      'flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1.5 py-1.5 text-left text-[12.5px] transition-colors duration-(--duration-fast) ' +
                      (active
                        ? 'text-foreground'
                        : 'text-muted-foreground group-hover/task:text-foreground')
                    }
                  >
                    <Icon
                      icon={TaskConversationGlyph}
                      size="xsm"
                      color="inherit"
                    />
                    <span className="truncate">{task.title}</span>
                  </button>
                  {onArchiveTask && (
                    <div
                      className={active ? '' : 'opacity-0 group-hover/task:opacity-100 group-focus-within/task:opacity-100'}
                    >
                      <Tooltip content="Archive" hasHoverIndication={false}>
                        <SidebarTaskArchiveButton
                          key={task.conversationId}
                          id={task.conversationId}
                          title={task.title}
                          onArchive={onArchiveTask}
                          stopsWork={() => archiveStopsWork(task, runs)}
                        />
                      </Tooltip>
                    </div>
                  )}
                </div>
              );
            })
          )}
          {taskState.nextCursor && (
            <button
              type="button"
              onClick={onLoadMoreTasks}
              className="mt-1 rounded-sm px-2 py-1.5 text-left text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
            >
              Load more tasks
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
