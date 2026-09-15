/**
 * Exec Console sidebar - the IDE command rail (2026-07-15 complete redesign).
 * Renders: the account row, the New/Search actions, the Repositories tree
 * (repository -> its voice threads), Tasks, and a minimal
 * help/settings footer. Modeled directly on the reference IDE rail: compact,
 * dark, quick to switch, and still not a settings dump.
 * Why: the rail is the app's primary navigation. Secondary destinations
 * (Memory / Skills / Voice / Tools) live behind Settings, not in the rail.
 * How it fits: ExecConsoleApp mirrors workspace + live state into props; this
 * renders them and calls back. It holds no state of its own.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useClerk, useUser } from '@clerk/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { execClerkAppearance } from '../shared/clerk-appearance.js';
import { useOrganization } from '../shared/OrganizationProvider.js';
import {
  ArchiveGlyph,
  AddRepositoryGlyph,
  CheckGlyph,
  ChevronDownGlyph,
  ChevronRightGlyph,
  ProfileGlyph,
  ForgetGlyph,
  NewGlyph,
  LoopGlyph,
  PlanGlyph,
  FolderGlyph,
  FolderOpenGlyph,
  SearchRowGlyph,
  SettingsGlyph,
  TaskConversationGlyph,
  ThreadsGlyph,
} from '../shared/icons.js';
import { isPlansRoute } from './cadence/cadence-model.js';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { isLoopsRoute } from './loops/loops-route.js';
import { useLoops } from './loops/useLoops.js';
import { useNotifications } from './notifications/useNotifications.js';
import { runStatusMeta } from './loops/loop-ui.js';
import { loopWorkspaceTitle, type LoopWorkspaceEntry } from '../shared/loop-types.js';
import { useOrchestration } from './orchestration/useOrchestration.js';
import { ActivityCard } from './orchestration/ActivityCard.js';
import { HarnessIcon } from './HarnessIcon.js';
import type { RunView } from '../shared/orchestration-types.js';
import { ExecCommandPalette } from './ExecCommandPalette.js';
import { RepositoryMenu, type RepositoryAction } from './modals/RepositoryMenu.js';
import type { Repository, Thread, Workspace } from './workspace-model.js';
import type { TaskState } from './task-model.js';

export interface SidebarProps {
  workspace: Workspace;
  activeThreadId: string | null;
  selectedRepositoryId: string | null;
  activeTaskConversationId: string | null;
  activePage: string;
  width: number;
  onResizeWidth: (width: number) => void;
  onNavigate: (target: string) => void;
  onRepositoryAction: (action: RepositoryAction) => void;
  onStartRepositoryWork: (repositoryId: string) => void;
  onRemoveThread: (threadId: string) => void;
  onDeleteRepository: (repositoryId: string) => void;
  taskState: TaskState;
  onOpenTask: (conversationId: string) => void;
  onArchiveTask?: (conversationId: string) => void;
  onLoadMoreTasks?: () => void;
  /** Open one parent or worker conversation, switching worktree if needed. */
  onOpenOrchestrationConversation?: (threadId: string, conversationId: string) => void;
}

// --- shared row styles ----------------------------------------------------------

/** Top-level action row: icon + label, dim -> bright. */
const ACTION_ROW =
  'flex w-full cursor-pointer items-center gap-2.5 rounded-sm px-2 py-1.5 text-left ' +
  'text-[13px] text-muted-foreground transition-colors duration-(--duration-fast) ' +
  'hover:bg-muted hover:text-foreground';

const PANEL_SECTION =
  'grid overflow-hidden transition-[grid-template-rows,flex-grow,flex-basis,max-height,min-height,opacity] duration-(--duration-wake) ease-(--motion-ease-standard)';

const PANEL_HEADER =
  'flex h-6 min-w-0 items-center gap-1.5 rounded-sm pl-0 pr-1.5 text-left text-[11px] font-semibold uppercase ' +
  'text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground ' +
  'focus-visible:ring-2 focus-visible:ring-ring/70';

const COLLAPSED_COUNT =
  'ml-1 rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground';

/** Fresh rails prioritize standalone tasks without overriding saved panel choices. */
const DEFAULT_PANELS = { repositoriesCollapsed: true, tasksCollapsed: false };

// --- repositories tree --------------------------------------------------------------

/** One voice-thread leaf under a repository (a workspace, not a conversation). */
function ThreadLeaf({
  thread,
  active,
  onOpen,
  onRemove,
  run,
  harnessIds = [],
}: {
  thread: Thread;
  active: boolean;
  onOpen: () => void;
  onRemove: () => void;
  /** Present when this workspace belongs to a Loop Run. */
  run?: LoopWorkspaceEntry;
  /** The coding agents this worktree has used, shown as quiet trailing icons. */
  harnessIds?: string[];
}): React.JSX.Element {
  const agents = run ? [] : harnessIds.slice(0, 3);
  return (
    <div className={'group/thread flex items-center rounded-sm ' + (active ? 'bg-accent' : 'hover:bg-muted')}>
      <button
        onClick={onOpen}
        className={'flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 pl-6 text-left text-[12.5px] ' +
          (active ? 'text-foreground' : 'text-muted-foreground group-hover/thread:text-foreground')}
      >
        {/* One glyph for every workspace in the tree. A Run-backed workspace is
            already named as one and carries its own state dot, and repeating
            the Loops mark down the tree only devalued the destination it
            belongs to. */}
        <Icon icon={ThreadsGlyph} size="xsm" color="inherit" />
        <span className="truncate">{run ? loopWorkspaceTitle(run) : thread.title}</span>
        {/* Trailing edge: state for a Run, otherwise the worktree's agents and a
            quiet queued/activity marker. Kept to one small cluster so the row
            stays a row, never a card. */}
        {run ? (
          // State by icon and accessible words, never by colour alone.
          <span className="ml-auto shrink-0" title={runStatusMeta(run.status).label}>
            <StatusDot
              variant={runStatusMeta(run.status).variant}
              label={`${loopWorkspaceTitle(run)}: ${runStatusMeta(run.status).label}`}
            />
          </span>
        ) : (
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {agents.map((harnessId) => (
              <HarnessIcon key={harnessId} harnessId={harnessId} label="" size="sm" />
            ))}
            {thread.queued ? (
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground">Queued</span>
            ) : thread.activity ? (
              <span className="h-2 w-2 rounded-full bg-primary" aria-label="Background reply ready" />
            ) : null}
          </span>
        )}
      </button>
      <Tooltip content="Archive" hasHoverIndication={false}>
        <button
          type="button"
          aria-label={`Archive ${thread.title}`}
          onClick={onRemove}
          className="mr-1 hidden h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground group-hover/thread:flex focus-visible:flex"
        >
          <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
    </div>
  );
}

/** A repository row + its nested threads. */
function RepositoryGroup({
  repository,
  threads,
  activeThreadId,
  onNavigate,
  onCreateThread,
  onRemoveThread,
  onDeleteRepository,
  activePage,
  runWorkspaces,
  orchestrationRuns,
  orchestrationAgents,
  onOpenOrchestrationConversation,
}: {
  repository: Repository;
  threads: Thread[];
  activeThreadId: string | null;
  onNavigate: (t: string) => void;
  onCreateThread: () => void;
  onRemoveThread: (threadId: string) => void;
  onDeleteRepository: () => void;
  activePage: string;
  runWorkspaces: Map<string, LoopWorkspaceEntry>;
  orchestrationRuns: Map<string, RunView>;
  orchestrationAgents: Map<string, string[]>;
  onOpenOrchestrationConversation?: (threadId: string, conversationId: string) => void;
}): React.JSX.Element {
  const [collapsed, setCollapsed] = useState(true);
  return (
    <div className="mb-1">
      <div className="flex items-center gap-1.5 rounded-sm pl-3 pr-1.5 py-1 text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${repository.name}`}
          onClick={() => setCollapsed((value) => !value)}
        >
          <Icon icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
          {/* Closed and open folders, so the disclosure state is readable from
              the icon and not only from the chevron beside it. */}
          <Icon icon={collapsed ? FolderGlyph : FolderOpenGlyph} size="xsm" color="inherit" />
          <span className="truncate text-[13px] font-medium text-foreground">{repository.name}</span>
        </button>
        {/* No Loops control on this row. It was a third action on a dense row
            for a destination that is one click away in the rail, and the
            Project-scoped view is reachable from the Loops index itself. */}
        <Tooltip content="Delete" hasHoverIndication={false}>
          <button
            type="button"
            className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-destructive"
            aria-label={`Delete ${repository.name}`}
            onClick={onDeleteRepository}
          >
            <Icon icon={ForgetGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
        <Tooltip content="New workspace" hasHoverIndication={false}>
          <button
            type="button"
            className="flex h-6 w-6 items-center justify-center rounded-sm hover:bg-background"
            aria-label={`New workspace in ${repository.name}`}
            onClick={onCreateThread}
          >
            <Icon icon={NewGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
      </div>
      {!collapsed && (
        <>
          {threads.map((t) => {
            // A Loop-owned workspace keeps its Loop leaf and state dot.
            const loopRun = runWorkspaces.get(t.id);
            if (loopRun) {
              return (
                <ThreadLeaf
                  key={t.id}
                  thread={t}
                  active={t.id === activeThreadId}
                  run={loopRun}
                  onOpen={() => onNavigate(`thread:${t.id}`)}
                  onRemove={() => onRemoveThread(t.id)}
                />
              );
            }
            const run = orchestrationRuns.get(t.id);
            if (run) {
              // While a worktree has active or attention-needing delegation, its
              // leaf becomes one compact Activity Card. It is a replacement, not
              // a new level of nesting, and it returns to a normal leaf once the
              // run is acknowledged.
              return (
                <ActivityCard
                  key={t.id}
                  run={run}
                  threadTitle={t.title}
                  branch={t.branch ?? null}
                  active={t.id === activeThreadId}
                  onOpenParent={() =>
                    onOpenOrchestrationConversation
                      ? onOpenOrchestrationConversation(t.id, run.parentConversationId)
                      : onNavigate(`thread:${t.id}`)
                  }
                  onOpenWorker={(worker) => {
                    if (worker.conversationId && onOpenOrchestrationConversation) {
                      onOpenOrchestrationConversation(t.id, worker.conversationId);
                    } else {
                      onNavigate(`thread:${t.id}`);
                    }
                  }}
                />
              );
            }
            // Every other worktree is a compact row that shows the coding
            // agents it used as quiet trailing icons.
            return (
              <ThreadLeaf
                key={t.id}
                thread={t}
                active={t.id === activeThreadId}
                harnessIds={orchestrationAgents.get(t.id) ?? []}
                onOpen={() => onNavigate(`thread:${t.id}`)}
                onRemove={() => onRemoveThread(t.id)}
              />
            );
          })}
        </>
      )}
    </div>
  );
}

// --- component ------------------------------------------------------------------

export function Sidebar({
  workspace,
  activeThreadId,
  selectedRepositoryId,
  activeTaskConversationId,
  activePage,
  width,
  onResizeWidth,
  onNavigate,
  onRepositoryAction,
  onStartRepositoryWork,
  onRemoveThread,
  onDeleteRepository,
  taskState,
  onOpenTask,
  onArchiveTask,
  onLoadMoreTasks,
  onOpenOrchestrationConversation,
}: SidebarProps): React.JSX.Element {
  const { repositories, threads } = workspace;
  // The same authoritative delegation snapshot the strips and cards read, so no
  // two surfaces can disagree about which worktree has active workers.
  const { runsByThread: orchestrationRuns, agentsByThread: orchestrationAgents } = useOrchestration();

  /** Whether the command palette launcher is open. UI-only rail state. */
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Read from the shared Loops snapshot rather than threaded through props: the
  // sidebar shows the same authoritative local state Home does, and a missed
  // event costs a few seconds of staleness rather than a wrong count.
  const { workspaces: runWorkspaces } = useLoops();
  // The rails count *open* problems, which is a different question from the
  // bell's unread count: this one clears when the problem does, not when
  // somebody looks. Both come from the one inbox snapshot, so no two numbers
  // on this screen can disagree.
  const { summary: notifications } = useNotifications();
  const attentionCount = notifications.openBySource.loops ?? 0;
  const planAttentionCount = notifications.openBySource.plans ?? 0;
  const [repositoryMenuOpen, setRepositoryMenuOpen] = useState(false);
  const repositoryMenuAnchor = useRef<HTMLButtonElement>(null);
  const { user } = useUser();
  const panelStorageKey = `exec.rail.panels.${user?.id ?? 'anonymous'}`;
  const [panels, setPanels] = useState(DEFAULT_PANELS);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(panelStorageKey);
      if (!raw) {
        setPanels(DEFAULT_PANELS);
        return;
      }
      const parsed = JSON.parse(raw) as Partial<typeof panels>;
      setPanels({
        repositoriesCollapsed: Boolean(parsed.repositoriesCollapsed),
        tasksCollapsed: Boolean(parsed.tasksCollapsed),
      });
    } catch {
      setPanels(DEFAULT_PANELS);
    }
  }, [panelStorageKey]);

  useEffect(() => {
    try {
      window.localStorage.setItem(panelStorageKey, JSON.stringify(panels));
    } catch {
      // Persistence is a convenience only.
    }
  }, [panelStorageKey, panels]);

  useEffect(() => {
    if (!activeThreadId) return;
    setPanels((current) => {
      if (!current.repositoriesCollapsed && current.tasksCollapsed) return current;
      return { repositoriesCollapsed: false, tasksCollapsed: true };
    });
  }, [activeThreadId]);

  // Choosing a repository from Home changes the work context before a
  // worktree exists. Expand the matching navigation surface immediately rather
  // than waiting for a later Free flow or Plan action to create a thread.
  useEffect(() => {
    if (!selectedRepositoryId) return;
    setPanels((current) => {
      if (!current.repositoriesCollapsed && current.tasksCollapsed) return current;
      return { repositoriesCollapsed: false, tasksCollapsed: true };
    });
  }, [selectedRepositoryId]);

  /** Threads point directly at repositories; the old Repository hop is gone. */
  const threadsFor = (repositoryId: string): Thread[] =>
    threads
      .filter((thread) => thread.repositoryId === repositoryId)
      .sort((a, b) => b.lastActive - a.lastActive);

  const openRepositoryTarget = (target: string): void => {
    setPanels({ repositoriesCollapsed: false, tasksCollapsed: true });
    onNavigate(target);
  };

  /** Resize from the rail's right edge; window listeners keep drag continuity. */
  const startWidthDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const left = event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    const root = document.getElementById('root');
    if (root) root.dataset.resizing = 'true';
    const onMove = (moveEvent: PointerEvent): void => {
      onResizeWidth(Math.min(420, Math.max(220, moveEvent.clientX - left)));
    };
    const stop = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      document.body.style.cursor = '';
      if (root) delete root.dataset.resizing;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    document.body.style.cursor = 'col-resize';
  };

  return (
    // Clip container: this <aside> IS the grid column, so collapsing the rail
    // (--col-side:0) must shrink it to nothing. All chrome (padding, border,
    // gap) lives on the inner fixed-width track below; the aside carries only
    // min-w-0 + overflow-hidden so a 0px column truly clips to zero (padding on
    // the aside itself would keep a ~20px sliver via border-box and leak the
    // rail chrome over the editor).
    <aside className="sidebar relative min-w-0 overflow-hidden bg-sidebar">
      <div
        className="flex h-full min-h-0 flex-col gap-2 border-r border-border px-3 pb-2.5 pt-2"
        style={{ width }}
      >
        <ExecCommandPalette
          isOpen={paletteOpen}
          onOpenChange={setPaletteOpen}
          onNavigate={onNavigate}
        />
      {/* Primary actions. */}
      <div className="flex flex-col gap-0.5">
        {/* 'new' rather than 'home': it clears the previous selection, focuses
            the prompt, and calls out where to type. Routing straight to 'home'
            landed on the page with nothing pointing at the one control. */}
        <button className={`${ACTION_ROW} ${activePage === 'home' ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('new')}>
          <Icon icon={NewGlyph} size="sm" color="inherit" />
          New
        </button>
        <button
          className={`${ACTION_ROW} ${paletteOpen ? 'bg-accent text-foreground' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={paletteOpen}
          onClick={() => setPaletteOpen(true)}
        >
          <Icon icon={SearchRowGlyph} size="sm" color="inherit" />
          Search
        </button>
        {/* One destination for the plan collection. `Kanban` and `Artifacts`
            were two entries over the same index; the aliases still resolve here,
            so an old link or bookmark keeps this row highlighted. */}
        <button className={`${ACTION_ROW} ${isPlansRoute(activePage) ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('plans')}>
          <Icon icon={PlanGlyph} size="sm" color="inherit" />
          Plans
          {planAttentionCount > 0 && <RailCount count={planAttentionCount} noun="plan" />}
        </button>
        {/* Loops always opens the index, never the Loop somebody looked at
            last: a destination that reopens an arbitrary previous item is a
            destination people stop trusting. */}
        <button className={`${ACTION_ROW} ${isLoopsRoute(activePage) ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('loops')}>
          <Icon icon={LoopGlyph} size="sm" color="inherit" />
          Loops
          {attentionCount > 0 && <RailCount count={attentionCount} noun="Run" />}
        </button>
      </div>

      <div className="-mx-3 mt-2 flex min-h-0 flex-1 flex-col gap-2 overflow-hidden border-t border-border px-3 pt-2">
        <section className={`${PANEL_SECTION} ${panels.repositoriesCollapsed ? 'max-h-7 min-h-7 grow-0 shrink-0 basis-auto grid-rows-[auto_0fr]' : 'max-h-full min-h-[92px] grow basis-0 grid-rows-[auto_1fr]'}`}>
          <div className="relative mb-1 flex h-6 items-center gap-1">
            <button
              type="button"
              className={`${PANEL_HEADER} flex-1`}
              aria-expanded={!panels.repositoriesCollapsed}
              aria-controls="sidebar-repositories"
              onClick={() => setPanels((current) => {
                if (current.repositoriesCollapsed) return { repositoriesCollapsed: false, tasksCollapsed: true };
                return { ...current, repositoriesCollapsed: true };
              })}
            >
              <Icon icon={panels.repositoriesCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
              <span className="truncate">Projects</span>
              {panels.repositoriesCollapsed && (
                <span className={COLLAPSED_COUNT}>
                  {repositories.length}
                </span>
              )}
            </button>
            <Tooltip content="Add Project" hasHoverIndication={false}>
              <button
                ref={repositoryMenuAnchor}
                className="ml-auto flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground"
                aria-label="Add Project"
                aria-haspopup="menu"
                aria-expanded={repositoryMenuOpen}
                onClick={() => setRepositoryMenuOpen((value) => !value)}
              >
                <Icon icon={AddRepositoryGlyph} size="xsm" color="inherit" />
              </button>
            </Tooltip>
            <RepositoryMenu
              open={repositoryMenuOpen}
              anchorRef={repositoryMenuAnchor}
              onClose={() => setRepositoryMenuOpen(false)}
              onSelect={(action) => {
                setRepositoryMenuOpen(false);
                onRepositoryAction(action);
              }}
            />
          </div>
          <div className={'min-h-0 overflow-hidden transition-opacity duration-(--duration-wake) ' + (panels.repositoriesCollapsed ? 'opacity-0' : 'opacity-100')}>
            <div
              id="sidebar-repositories"
              aria-hidden={panels.repositoriesCollapsed}
              inert={panels.repositoriesCollapsed}
              className="h-full min-h-0 overflow-x-hidden overflow-y-auto pb-1"
            >
              {repositories.length === 0 ? (
                <p className="px-2 py-1 text-[13px] text-muted-foreground">Add a Project to start.</p>
              ) : repositories.map((p) => (
                <RepositoryGroup
                  key={p.id}
                  repository={p}
                  threads={threadsFor(p.id)}
                  activeThreadId={activeThreadId}
                  onNavigate={openRepositoryTarget}
                  onCreateThread={() => {
                    setPanels({ repositoriesCollapsed: false, tasksCollapsed: true });
                    onStartRepositoryWork(p.id);
                  }}
                  onRemoveThread={onRemoveThread}
                  onDeleteRepository={() => onDeleteRepository(p.id)}
                  activePage={activePage}
                  runWorkspaces={runWorkspaces}
                  orchestrationRuns={orchestrationRuns}
                  orchestrationAgents={orchestrationAgents}
                  onOpenOrchestrationConversation={onOpenOrchestrationConversation}
                />
              ))}
            </div>
          </div>
        </section>

        <section className={`${PANEL_SECTION} ${panels.tasksCollapsed ? 'max-h-7 min-h-7 grow-0 shrink-0 basis-auto grid-rows-[auto_0fr]' : 'max-h-full min-h-[92px] grow basis-0 grid-rows-[auto_1fr]'}`}>
          <div className="relative mb-1 flex h-6 items-center gap-1">
            <button
              type="button"
              className={`${PANEL_HEADER} flex-1`}
              aria-expanded={!panels.tasksCollapsed}
              aria-controls="sidebar-tasks"
              onClick={() => setPanels((current) => {
                if (current.tasksCollapsed) return { repositoriesCollapsed: true, tasksCollapsed: false };
                return { ...current, tasksCollapsed: true };
              })}
            >
              <Icon icon={panels.tasksCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
              <span className="truncate">Tasks</span>
              {panels.tasksCollapsed && (
                <span className={COLLAPSED_COUNT}>
                  {taskState.tasks.length}
                </span>
              )}
            </button>
            <Tooltip content="New task" hasHoverIndication={false}>
              <button
                type="button"
                className="ml-auto flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground"
                aria-label="New task"
                onClick={() => onNavigate('new')}
              >
                <Icon icon={NewGlyph} size="xsm" color="inherit" />
              </button>
            </Tooltip>
          </div>
          <div className={'min-h-0 overflow-hidden transition-opacity duration-(--duration-wake) ' + (panels.tasksCollapsed ? 'opacity-0' : 'opacity-100')}>
            <div
              id="sidebar-tasks"
              aria-hidden={panels.tasksCollapsed}
              inert={panels.tasksCollapsed}
              className="h-full min-h-0 overflow-x-hidden overflow-y-auto px-1.5 pb-1"
            >
              {taskState.tasks.length === 0 ? (
                <p className="px-2 py-1 text-[13px] text-muted-foreground">No tasks yet.</p>
              ) : taskState.tasks.map((task) => {
                const active = activeTaskConversationId === task.conversationId;
                return (
                  <div
                    key={task.conversationId}
                    className={'group/task flex w-full items-center rounded-sm ' + (active ? 'bg-accent' : 'hover:bg-muted')}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenTask(task.conversationId)}
                      className={
                        'flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1.5 py-1.5 text-left text-[12.5px] transition-colors duration-(--duration-fast) ' +
                        (active ? 'text-foreground' : 'text-muted-foreground group-hover/task:text-foreground')
                      }
                    >
                      <Icon icon={TaskConversationGlyph} size="xsm" color="inherit" />
                      <span className="truncate">{task.title}</span>
                    </button>
                    <Tooltip content="Archive" hasHoverIndication={false}>
                      <button
                        type="button"
                        aria-label={`Archive ${task.title}`}
                        onClick={() => onArchiveTask?.(task.conversationId)}
                        className="mr-1 hidden h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground group-hover/task:flex focus-visible:flex"
                      >
                        <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
                      </button>
                    </Tooltip>
                  </div>
                );
              })}
              {taskState.nextCursor && (
                <button
                  type="button"
                  onClick={onLoadMoreTasks}
                  className="mt-1 rounded-sm px-2 py-1.5 text-left text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
                >
                  Load more tasks
                </button>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Footer account row with help + settings. */}
      <div className="-mx-3 flex flex-col gap-1.5 border-t border-border px-3 pt-2">
        <div className="flex items-center gap-1">
          <AccountButton onOpenSettings={() => onNavigate('settings')} />
        </div>
      </div>
      </div>
      <div
        role="separator"
        aria-label="Resize sidebar"
        aria-orientation="vertical"
        aria-valuemin={220}
        aria-valuemax={420}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        onPointerDown={startWidthDrag}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const delta = event.key === 'ArrowRight' ? 8 : -8;
          onResizeWidth(Math.min(420, Math.max(220, width + delta)));
        }}
        className="absolute right-0 top-0 z-20 h-full w-1.5 cursor-col-resize outline-none after:absolute after:content-[''] after:inset-y-0 after:left-1/2 after:w-[3px] after:-translate-x-1/2 after:bg-transparent after:transition-colors hover:after:bg-text-primary/30 focus-visible:after:bg-text-primary/40"
      />
    </aside>
  );
}

/**
 * The footer account row.
 *
 * This is Exec's own control, not Clerk's `UserButton`. The button rendered a
 * popover whose descriptors are shared with the account modal, so every class
 * override that tightened the popover also squeezed the modal. Owning the row
 * means the rail matches the other rail rows exactly, and Clerk's account UI is
 * asked to open at its own full size with only Exec's palette applied.
 */
/**
 * How many things on this destination are waiting for somebody.
 *
 * Quiet, and announced only when it changes: a number that re-announces itself
 * on every poll is a number people mute.
 */
function RailCount({ count, noun }: { count: number; noun: string }): React.JSX.Element {
  return (
    <span
      className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground"
      aria-live="polite"
      aria-label={`${count} ${count === 1 ? `${noun} needs` : `${noun}s need`} attention`}
    >
      {count}
    </span>
  );
}

function AccountButton({
  onOpenSettings,
}: {
  onOpenSettings?: () => void;
}): React.JSX.Element {
  const { user } = useUser();
  const { openUserProfile } = useClerk();
  const { active, memberships, activate } = useOrganization();
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const name = user?.fullName ?? user?.username ?? user?.primaryEmailAddress?.emailAddress ?? 'Account';
  const email = user?.primaryEmailAddress?.emailAddress ?? null;
  const itemCount = memberships.length + 2;

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const activeIndex = memberships.findIndex((membership) => membership.id === active?.id);
    setFocused(Math.max(0, activeIndex));
  }, [active?.id, memberships, open]);

  useEffect(() => {
    if (open) itemRefs.current[focused]?.focus();
  }, [focused, open]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close(false);
    };
    window.addEventListener('pointerdown', dismiss);
    return () => window.removeEventListener('pointerdown', dismiss);
  }, [close, open]);

  const choose = (index: number): void => {
    if (index < memberships.length) {
      const membership = memberships[index];
      close(true);
      if (membership && membership.id !== active?.id) void activate(membership.id);
      return;
    }
    close(false);
    if (index === memberships.length) {
      if (onOpenSettings) onOpenSettings();
      return;
    }
    openUserProfile(execClerkAppearance());
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setFocused((current) => Math.min(itemCount - 1, current + 1));
        return;
      case 'ArrowUp':
        event.preventDefault();
        setFocused((current) => Math.max(0, current - 1));
        return;
      case 'Home':
        event.preventDefault();
        setFocused(0);
        return;
      case 'End':
        event.preventDefault();
        setFocused(itemCount - 1);
        return;
      case 'Escape':
        event.preventDefault();
        close(true);
        return;
      case 'Enter':
      case ' ':
        event.preventDefault();
        choose(focused);
        return;
      default:
    }
  };

  return (
    <div className="relative w-full">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        title={`${active?.name ?? 'Workspace'} · ${name}`}
        className="group/account flex h-10 w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm px-1.5 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
      >
        {user?.imageUrl ? (
          <img src={user.imageUrl} alt="" aria-hidden="true" className="size-6 shrink-0 rounded-pill border border-border object-cover" />
        ) : (
          <span className="flex size-6 shrink-0 items-center justify-center rounded-pill bg-muted text-icon-secondary">
            <Icon icon={ProfileGlyph} size="xsm" color="inherit" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium leading-4 text-foreground">{active?.name ?? 'Workspace'}</span>
          <span className="block truncate text-[11px] leading-3.5 text-muted-foreground">{name}</span>
        </span>
        <span aria-hidden="true" className={`shrink-0 text-icon-secondary transition-transform duration-(--duration-fast) ${open ? 'rotate-180' : ''}`}>
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
      </button>

      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Account and workspace"
          tabIndex={-1}
          onKeyDown={onKeyDown}
          className="absolute bottom-[calc(100%+6px)] left-0 z-40 w-full overflow-hidden rounded-card border border-border bg-card p-1 shadow-floating focus:outline-none"
        >
          <div className="px-2 pb-2 pt-1.5">
            <p className="truncate text-[13px] font-medium text-foreground">{name}</p>
            {email && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{email}</p>}
          </div>
          <div className="border-t border-border pt-1">
            <p className="px-2 py-1 type-hint text-muted-foreground">Workspace</p>
            <div className="max-h-48 overflow-y-auto">
              {memberships.map((membership, index) => {
                const current = membership.id === active?.id;
                return (
                  <button
                    key={membership.id}
                    ref={(node) => { itemRefs.current[index] = node; }}
                    type="button"
                    role="menuitemradio"
                    aria-checked={current}
                    tabIndex={focused === index ? 0 : -1}
                    onFocus={() => setFocused(index)}
                    onClick={() => choose(index)}
                    className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${focused === index ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
                  >
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted text-[10px] font-medium uppercase text-foreground">
                      {membership.name.slice(0, 1)}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{membership.name}</span>
                    <span className="type-hint shrink-0 normal-case tracking-normal text-muted-foreground">
                      {membership.current_role === 'org:admin' ? 'Admin' : 'Member'}
                    </span>
                    <span className={`flex w-3 shrink-0 ${current ? 'text-foreground' : 'text-transparent'}`} aria-hidden="true">
                      <Icon icon={CheckGlyph} size="xsm" color="inherit" />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="mt-1 border-t border-border pt-1">
            <button
              ref={(node) => { itemRefs.current[memberships.length] = node; }}
              type="button"
              role="menuitem"
              tabIndex={focused === memberships.length ? 0 : -1}
              onFocus={() => setFocused(memberships.length)}
              onClick={() => choose(memberships.length)}
              className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${focused === memberships.length ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
            >
              <Icon icon={SettingsGlyph} size="xsm" color="inherit" />
              Settings
            </button>
            <button
              ref={(node) => { itemRefs.current[memberships.length + 1] = node; }}
              type="button"
              role="menuitem"
              tabIndex={focused === memberships.length + 1 ? 0 : -1}
              onFocus={() => setFocused(memberships.length + 1)}
              onClick={() => choose(memberships.length + 1)}
              className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${focused === memberships.length + 1 ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
            >
              <Icon icon={ProfileGlyph} size="xsm" color="inherit" />
              Account settings
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
