/**
 * Exec Console sidebar — the IDE command rail (2026-07-15 complete redesign).
 * Renders: the account row, the Work/Code switcher, the New/Search/Workspaces
 * actions, the Repositories tree (repository → its voice threads), and a minimal
 * help/settings footer. Modeled directly on the reference IDE rail: spacious,
 * pure-black, quick to switch — never a task history, never a settings dump.
 * Why: the rail is the app's primary navigation. Secondary destinations
 * (Memory / Skills / Voice / Tools) live behind Settings, not in the rail.
 * How it fits: ExecConsoleApp mirrors mode + workspace + live state into props; this
 * renders them and calls back. It holds no state of its own.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { useRef, useState } from 'react';
import {
  ArchiveGlyph,
  AddRepositoryGlyph,
  ChevronDownGlyph,
  ChevronRightGlyph,
  ContextGlyph,
  FileGlyph,
  FolderGlyph,
  ForgetGlyph,
  NewGlyph,
  RepoGlyph,
  SearchRowGlyph,
  TasksGlyph,
  ThreadsGlyph,
  WorkspacesRowGlyph,
} from '../shared/icons.js';
import { ExecCommandPalette } from './ExecCommandPalette.js';
import { RepositoryMenu, type RepositoryAction } from './modals/RepositoryMenu.js';
import { WorkspaceSwitcher, type WorkspaceMode } from './WorkspaceSwitcher.js';
import type { Repository, Thread, Workspace } from './workspace-model.js';
import type { WorkTask, WorkRepository, WorkState } from './work-model.js';
import type { CadenceTask } from './cadence/cadence-model.js';

export interface SidebarProps {
  mode: WorkspaceMode;
  onModeChange: (mode: WorkspaceMode) => void;
  workspace: Workspace;
  activeThreadId: string | null;
  activePage: string;
  width: number;
  onResizeWidth: (width: number) => void;
  onNavigate: (target: string) => void;
  onRepositoryAction: (action: RepositoryAction) => void;
  onCreateThread: (repositoryId: string) => void;
  onRemoveThread: (threadId: string) => void;
  onDeleteRepository: (repositoryId: string) => void;
  workState?: WorkState;
  activeWorkTarget?: string | null;
  onWorkCreateRepository?: () => void;
  onWorkOpenTarget?: (target: string) => void;
  onWorkNewTask?: () => void;
  cadenceTasks?: CadenceTask[];
}

// --- shared row styles ----------------------------------------------------------

/** Top-level action row (Create/Search/Workspaces): icon + label, dim → bright. */
const ACTION_ROW =
  'flex w-full cursor-pointer items-center gap-3 rounded-sm px-2 py-1.5 text-left ' +
  'text-[13.5px] text-muted-foreground transition-colors duration-(--duration-fast) ' +
  'hover:bg-muted hover:text-foreground';

// --- repositories tree --------------------------------------------------------------

/** One voice-thread leaf under a repository (a workspace, not a conversation). */
function ThreadLeaf({
  thread,
  active,
  onOpen,
  onRemove,
}: {
  thread: Thread;
  active: boolean;
  onOpen: () => void;
  onRemove: () => void;
}): React.JSX.Element {
  return (
    <div className={'group/thread flex items-center rounded-sm ' + (active ? 'bg-accent' : 'hover:bg-muted')}>
      <button
        onClick={onOpen}
        className={'flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pl-7 text-left text-[13px] ' +
          (active ? 'text-foreground' : 'text-muted-foreground group-hover/thread:text-foreground')}
      >
        <Icon icon={ThreadsGlyph} size="xsm" color="inherit" />
        <span className="truncate">{thread.title}</span>
        {thread.queued ? (
          <span className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground">Queued</span>
        ) : thread.activity ? (
          <span className="ml-auto h-2 w-2 rounded-full bg-primary" aria-label="Background reply ready" />
        ) : null}
      </button>
      <button
        type="button"
        aria-label={`Archive ${thread.title}`}
        onClick={onRemove}
        className="mr-1 hidden h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground group-hover/thread:flex focus-visible:flex"
      >
        <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
      </button>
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
  cadenceTasks,
  activePage,
}: {
  repository: Repository;
  threads: Thread[];
  activeThreadId: string | null;
  onNavigate: (t: string) => void;
  onCreateThread: () => void;
  onRemoveThread: (threadId: string) => void;
  onDeleteRepository: () => void;
  cadenceTasks: CadenceTask[];
  activePage: string;
}): React.JSX.Element {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className="mb-1">
      <div className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${repository.name}`}
          onClick={() => setCollapsed((value) => !value)}
        >
          <Icon icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
          <Icon icon={RepoGlyph} size="xsm" color="inherit" />
          <span className="truncate text-[13.5px] font-medium text-foreground">{repository.name}</span>
        </button>
        <button
          type="button"
          className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-destructive"
          aria-label={`Delete ${repository.name}`}
          onClick={onDeleteRepository}
        >
          <Icon icon={ForgetGlyph} size="xsm" color="inherit" />
        </button>
        <button
          type="button"
          className="flex h-6 w-6 items-center justify-center rounded-sm hover:bg-background"
          aria-label={`New workspace in ${repository.name}`}
          onClick={onCreateThread}
        >
          <Icon icon={NewGlyph} size="xsm" color="inherit" />
        </button>
      </div>
      {!collapsed && (
        <>
          {cadenceTasks.map((task) => {
            const active = activePage.includes(task.id);
            return (
              <button key={task.id} type="button" title={`${task.title} · ${task.status.replace('_', ' ')}`} onClick={() => onNavigate(`cadence-task:${task.id}`)} className={`flex w-full min-w-0 items-center gap-2 rounded-sm py-1.5 pl-7 pr-2 text-left text-[13px] transition-colors ${active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}>
                <span className={task.status === 'done' ? 'text-success' : task.status === 'review' ? 'text-act' : task.status === 'in_progress' ? 'text-primary' : 'text-muted-foreground'} aria-hidden="true">●</span>
                <span className="truncate">{task.title}</span>
                <span className="sr-only">{task.status.replace('_', ' ')}</span>
              </button>
            );
          })}
          {threads.map((t) => (
            <ThreadLeaf
              key={t.id}
              thread={t}
              active={t.id === activeThreadId}
              onOpen={() => onNavigate(`thread:${t.id}`)}
              onRemove={() => onRemoveThread(t.id)}
            />
          ))}
        </>
      )}
    </div>
  );
}

function WorkRepositoryGroup({
  repository,
  tasks,
  activeWorkTarget,
  onOpenTarget,
}: {
  repository: WorkRepository;
  tasks: WorkTask[];
  activeWorkTarget: string | null | undefined;
  onOpenTarget: (target: string) => void;
}): React.JSX.Element {
  const [collapsed, setCollapsed] = useState(false);
  const repositoryTarget = `repository:${repository.id}`;
  const repositoryActive = activeWorkTarget === repositoryTarget;

  return (
    <div className="mb-1">
      <div
        className={
          'group/repository flex items-center gap-1 rounded-sm px-1.5 py-1.5 text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ' +
          (repositoryActive ? 'bg-accent text-foreground' : '')
        }
      >
        <button
          type="button"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm outline-none hover:bg-background/70 focus-visible:ring-1 focus-visible:ring-agent"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${repository.name}`}
          onClick={() => setCollapsed((value) => !value)}
        >
          <Icon icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
        </button>
        <button
          type="button"
          onClick={() => onOpenTarget(repositoryTarget)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-agent"
        >
          <Icon icon={FolderGlyph} size="xsm" color="inherit" />
          <span className="truncate text-[13.5px] font-medium text-foreground">{repository.name}</span>
        </button>
      </div>
      {!collapsed && (
        <div className="mt-0.5 flex flex-col gap-0.5">
          {tasks.length === 0 ? (
            <p className="py-1.5 pl-7 pr-2 text-[12.5px] text-muted-foreground">No tasks yet.</p>
          ) : tasks.map((task) => {
            const target = `task:${task.id}`;
            const active = activeWorkTarget === target;
            return (
              <button
                key={task.id}
                type="button"
                onClick={() => onOpenTarget(target)}
                className={
                  'flex min-w-0 items-center gap-2 rounded-sm py-1.5 pl-7 pr-2 text-left text-[13px] transition-colors duration-(--duration-fast) ' +
                  (active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground')
                }
              >
                <Icon icon={ThreadsGlyph} size="xsm" color="inherit" />
                <span className="truncate">{task.title}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// --- component ------------------------------------------------------------------

export function Sidebar({
  mode,
  onModeChange,
  workspace,
  activeThreadId,
  activePage,
  width,
  onResizeWidth,
  onNavigate,
  onRepositoryAction,
  onCreateThread,
  onRemoveThread,
  onDeleteRepository,
  workState,
  activeWorkTarget,
  onWorkCreateRepository,
  onWorkOpenTarget,
  onWorkNewTask,
  cadenceTasks = [],
}: SidebarProps): React.JSX.Element {
  const { repositories, threads } = workspace;

  /** Whether the command palette launcher is open. UI-only rail state. */
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [repositoryMenuOpen, setRepositoryMenuOpen] = useState(false);
  const repositoryMenuAnchor = useRef<HTMLButtonElement>(null);

  /** Threads point directly at repositories; the old Repository hop is gone. */
  const threadsFor = (repositoryId: string): Thread[] =>
    threads
      .filter((thread) => thread.repositoryId === repositoryId)
      .sort((a, b) => b.lastActive - a.lastActive);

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

  if (mode === 'work') {
    const workRepositorys = workState?.repositories ?? [];
    const workTasks = workState?.tasks ?? [];
    const generalWorkTasks = workTasks.filter((task) => !task.repositoryId);
    const tasksForRepository = (repositoryId: string): WorkTask[] =>
      workTasks
        .filter((task) => task.repositoryId === repositoryId)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    const openWorkTarget = (target: string): void => onWorkOpenTarget?.(target);

    return (
      <aside className="sidebar relative min-w-0 overflow-hidden bg-sidebar">
        <div className="flex h-full min-h-0 flex-col gap-2 border-r border-border px-3 pb-2.5" style={{ width }}>
          <div className="mt-1 flex items-center gap-2">
            <WorkspaceSwitcher mode={mode} onChange={onModeChange} />
            <button
              type="button"
              className="ml-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
              aria-label="Search commands"
              onClick={() => setPaletteOpen(true)}
            >
              <Icon icon={SearchRowGlyph} size="sm" color="inherit" />
            </button>
          </div>
          <ExecCommandPalette isOpen={paletteOpen} onOpenChange={setPaletteOpen} onNavigate={onNavigate} />

          <div className="flex flex-col gap-0.5">
            <button className={ACTION_ROW} onClick={onWorkNewTask}>
              <Icon icon={NewGlyph} size="sm" color="inherit" />
              New Task
            </button>
            <button className={ACTION_ROW} onClick={() => onNavigate('search')}>
              <Icon icon={ContextGlyph} size="sm" color="inherit" />
              Context
            </button>
            <button className={ACTION_ROW} onClick={() => onNavigate('home')}>
              <Icon icon={WorkspacesRowGlyph} size="sm" color="inherit" />
              Scheduled
              <span className="ml-auto rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">Preview</span>
            </button>
          </div>

          <div className="-mx-3 mt-2 flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto border-t border-border px-3 pt-3">
            <div className="mb-2 flex h-6 items-center gap-2 px-2">
              <span className="text-[12.5px] font-medium text-muted-foreground">Repositorys</span>
              <button
                className="ml-auto flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground"
                aria-label="Create repository"
                onClick={onWorkCreateRepository}
              >
                <Icon icon={AddRepositoryGlyph} size="xsm" color="inherit" />
              </button>
            </div>

            <div className="mb-6 flex flex-col gap-0.5">
              {workRepositorys.length === 0 ? (
                <p className="px-2 py-1 text-[13px] text-muted-foreground">Add a repository to get started.</p>
              ) : workRepositorys.map((repository) => (
                <WorkRepositoryGroup
                  key={repository.id}
                  repository={repository}
                  tasks={tasksForRepository(repository.id)}
                  activeWorkTarget={activeWorkTarget}
                  onOpenTarget={openWorkTarget}
                />
              ))}
            </div>

            <div className="mb-2 flex h-6 items-center gap-2 px-2">
              <span className="text-[12.5px] font-medium text-muted-foreground">Tasks</span>
            </div>
            <div className="flex flex-col gap-0.5">
              {generalWorkTasks.length === 0 ? (
                <p className="px-2 py-1 text-[13px] text-muted-foreground">Recent tasks appear here.</p>
              ) : generalWorkTasks.map((task) => {
                const target = `task:${task.id}`;
                const active = activeWorkTarget === target;
                return (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => openWorkTarget(target)}
                    className={
                      'truncate rounded-sm px-2 py-1.5 text-left text-[13.5px] transition-colors duration-(--duration-fast) ' +
                      (active ? 'bg-accent text-foreground' : 'text-foreground hover:bg-muted')
                    }
                  >
                    {task.title}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="-mx-3 flex flex-col gap-1.5 border-t border-border px-3 pt-2">
            <div className="flex items-center gap-1">
              <button
                className={
                  'flex min-w-0 flex-1 items-center gap-2.5 rounded-sm px-1.5 py-1 text-left ' +
                  'transition-colors duration-(--duration-fast) hover:bg-muted'
                }
                aria-label="Profile"
                onClick={() => onNavigate('profile')}
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-profile-avatar text-[11px] font-semibold text-white">
                  A
                </span>
                <span className="truncate text-[13px] font-medium text-foreground">A Maajith</span>
                <span className="ml-auto flex shrink-0 items-center text-muted-foreground">
                  <Icon icon={ChevronDownGlyph} size="sm" color="inherit" />
                </span>
              </button>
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

  return (
    // Clip container: this <aside> IS the grid column, so collapsing the rail
    // (--col-side:0) must shrink it to nothing. All chrome (padding, border,
    // gap) lives on the inner fixed-width track below; the aside carries only
    // min-w-0 + overflow-hidden so a 0px column truly clips to zero (padding on
    // the aside itself would keep a ~20px sliver via border-box and leak the
    // Work/Code icon over the editor).
    <aside className="sidebar relative min-w-0 overflow-hidden bg-sidebar">
      <div
        className="flex h-full min-h-0 flex-col gap-2 border-r border-border px-3 pb-2.5"
        style={{ width }}
      >
        {/* Small clearance below the macOS traffic-light band without making
            the Work/Code switcher feel detached from the rail. The switcher
            stays compact on the left; the search launcher anchors the right. */}
        <div className="mt-1 flex items-center gap-2">
          <WorkspaceSwitcher mode={mode} onChange={onModeChange} />
          <button
            type="button"
            className="ml-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-label="Search commands"
            onClick={() => setPaletteOpen(true)}
          >
            <Icon icon={SearchRowGlyph} size="sm" color="inherit" />
          </button>
        </div>
        <ExecCommandPalette
          isOpen={paletteOpen}
          onOpenChange={setPaletteOpen}
          onNavigate={onNavigate}
        />

      {/* Primary actions. */}
      <div className="flex flex-col gap-0.5">
        <button className={`${ACTION_ROW} ${activePage === 'new' ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('new')}>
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
        <button className={`${ACTION_ROW} ${activePage === 'kanban' ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('kanban')}>
          <Icon icon={TasksGlyph} size="sm" color="inherit" />
          Kanban
        </button>
        <button className={`${ACTION_ROW} ${activePage === 'artifacts' ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('artifacts')}>
          <Icon icon={FileGlyph} size="sm" color="inherit" />
          Artifacts
        </button>
      </div>

      {/* Repositories tree — the scroll region. */}
      <div className="-mx-3 mt-2 flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto border-t border-border px-3 pt-3">
        <div className="relative mb-2 flex h-6 items-center gap-2 px-2">
          <span className="text-[12.5px] font-medium text-muted-foreground">
            {mode === 'code' ? 'Repositories' : 'Repositorys'}
          </span>
          <button
            ref={repositoryMenuAnchor}
            className="ml-auto flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground"
            aria-label="Add repository"
            aria-haspopup="menu"
            aria-expanded={repositoryMenuOpen}
            onClick={() => setRepositoryMenuOpen((value) => !value)}
          >
            <Icon icon={AddRepositoryGlyph} size="xsm" color="inherit" />
          </button>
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

        {repositories.length === 0 ? (
          <p className="px-2 py-1 text-[13px] text-muted-foreground">Add a repository to get started.</p>
        ) : (
          <>
            {repositories.map((p) => (
              <RepositoryGroup
                key={p.id}
                repository={p}
                threads={threadsFor(p.id)}
                activeThreadId={activeThreadId}
                onNavigate={onNavigate}
                onCreateThread={() => onCreateThread(p.id)}
                onRemoveThread={onRemoveThread}
                onDeleteRepository={() => onDeleteRepository(p.id)}
                cadenceTasks={cadenceTasks.filter((task) => task.repositoryId === p.id)}
                activePage={activePage}
              />
            ))}
          </>
        )}
      </div>

      {/* Footer account row with help + settings. */}
      <div className="-mx-3 flex flex-col gap-1.5 border-t border-border px-3 pt-2">
        <div className="flex items-center gap-1">
          <button
            className={
              'flex min-w-0 flex-1 items-center gap-2.5 rounded-sm px-1.5 py-1 text-left ' +
              'transition-colors duration-(--duration-fast) hover:bg-muted'
            }
            aria-label="Profile"
            onClick={() => onNavigate('profile')}
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-profile-avatar text-[11px] font-semibold text-white">
              A
            </span>
            <span className="truncate text-[13px] font-medium text-foreground">A Maajith</span>
            <span className="ml-auto flex shrink-0 items-center text-muted-foreground">
              <Icon icon={ChevronDownGlyph} size="sm" color="inherit" />
            </span>
          </button>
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
