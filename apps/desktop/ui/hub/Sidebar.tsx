/**
 * Hub sidebar — the IDE command rail (2026-07-15 complete redesign).
 * Renders: the account row, the Work/Code switcher, the New/Search/Workspaces
 * actions, the Projects tree (project → its voice threads), and a minimal
 * help/settings footer. Modeled directly on the reference IDE rail: spacious,
 * pure-black, quick to switch — never a chat history, never a settings dump.
 * Why: the rail is the app's primary navigation. Secondary destinations
 * (Memory / Skills / Voice / Tools) live behind Settings, not in the rail.
 * How it fits: HubApp mirrors mode + workspace + live state into props; this
 * renders them and calls back. It holds no state of its own.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { useState } from 'react';
import {
  ChevronDownGlyph,
  NewGlyph,
  RepoGlyph,
  SearchRowGlyph,
  ThreadsGlyph,
  WorkspacesRowGlyph,
} from '../shared/icons.js';
import { HubCommandPalette } from './HubCommandPalette.js';
import { WorkspaceSwitcher, type WorkspaceMode } from './WorkspaceSwitcher.js';
import type { Project, VoiceThread, Workspace } from './workspace-model.js';

export interface SidebarProps {
  mode: WorkspaceMode;
  onModeChange: (mode: WorkspaceMode) => void;
  workspace: Workspace;
  activeThreadId: string | null;
  activePage: string;
  width: number;
  onResizeWidth: (width: number) => void;
  onNavigate: (target: string) => void;
}

// --- shared row styles ----------------------------------------------------------

/** Top-level action row (Create/Search/Workspaces): icon + label, dim → bright. */
const ACTION_ROW =
  'flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left ' +
  'text-[13.5px] text-muted-foreground transition-colors duration-(--duration-fast) ' +
  'hover:bg-muted hover:text-foreground';

// --- projects tree --------------------------------------------------------------

/** One voice-thread leaf under a project (a workspace, not a conversation). */
function ThreadLeaf({
  thread,
  active,
  onOpen,
}: {
  thread: VoiceThread;
  active: boolean;
  onOpen: () => void;
}): React.JSX.Element {
  return (
    <button
      onClick={onOpen}
      className={
        'flex w-full cursor-pointer items-center gap-2 rounded-md py-1.5 pl-7 pr-2 text-left ' +
        'text-[13px] transition-colors duration-(--duration-fast) ' +
        (active
          ? 'bg-accent text-foreground'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground')
      }
    >
      <Icon icon={ThreadsGlyph} size="xsm" color="inherit" />
      <span className="truncate">{thread.title}</span>
    </button>
  );
}

/** A project row + its nested threads. */
function ProjectGroup({
  project,
  threads,
  activeThreadId,
  onNavigate,
}: {
  project: Project;
  threads: VoiceThread[];
  activeThreadId: string | null;
  onNavigate: (t: string) => void;
}): React.JSX.Element {
  return (
    <div className="mb-1">
      <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground">
        <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-[4px]"
          style={{ background: project.color ?? 'var(--color-text-dim)' }}
        />
        <span className="truncate text-[13.5px] font-medium text-foreground">{project.name}</span>
      </div>
      {threads.map((t) => (
        <ThreadLeaf
          key={t.id}
          thread={t}
          active={t.id === activeThreadId}
          onOpen={() => onNavigate(`thread:${t.id}`)}
        />
      ))}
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
}: SidebarProps): React.JSX.Element {
  const { projects, repositories, threads } = workspace;

  /** Whether the command palette launcher is open. UI-only rail state. */
  const [paletteOpen, setPaletteOpen] = useState(false);

  /** Threads that belong to a project (resolved through repo.projectId). */
  const threadsFor = (projectId: string): VoiceThread[] => {
    const repoIds = new Set(repositories.filter((r) => r.projectId === projectId).map((r) => r.id));
    return threads
      .filter((t) => t.repoId && repoIds.has(t.repoId))
      .sort((a, b) => b.lastActive - a.lastActive);
  };
  /** Threads not tied to any project fall into a flat "Recent" list. */
  const projectRepoIds = new Set(
    repositories.filter((r) => r.projectId).map((r) => r.id),
  );
  const looseThreads = threads
    .filter((t) => !t.repoId || !projectRepoIds.has(t.repoId))
    .sort((a, b) => b.lastActive - a.lastActive);

  /** Resize from the rail's right edge; window listeners keep drag continuity. */
  const startWidthDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const left = event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    const onMove = (moveEvent: PointerEvent): void => {
      onResizeWidth(Math.min(420, Math.max(220, moveEvent.clientX - left)));
    };
    const stop = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      document.body.style.cursor = '';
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
            className="ml-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-label="Search commands"
            onClick={() => setPaletteOpen(true)}
          >
            <Icon icon={SearchRowGlyph} size="sm" color="inherit" />
          </button>
        </div>
        <HubCommandPalette
          isOpen={paletteOpen}
          onOpenChange={setPaletteOpen}
          onNavigate={onNavigate}
        />

      {/* Primary actions. */}
      <div className="flex flex-col gap-0.5">
        <button className={ACTION_ROW} onClick={() => onNavigate('live')}>
          <Icon icon={NewGlyph} size="sm" color="inherit" />
          New
        </button>
        <button className={ACTION_ROW} onClick={() => onNavigate('search')}>
          <Icon icon={SearchRowGlyph} size="sm" color="inherit" />
          Search
        </button>
        <button className={ACTION_ROW} onClick={() => onNavigate('live')}>
          <Icon icon={WorkspacesRowGlyph} size="sm" color="inherit" />
          Workspaces
        </button>
      </div>

      {/* Projects tree — the scroll region. */}
      <div className="-mx-3 mt-2 flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto border-t border-border px-3 pt-3">
        <div className="mb-2 flex h-6 items-center gap-2 px-2">
          <span className="text-[12.5px] font-medium text-muted-foreground">
            Projects
          </span>
          <button
            className="ml-auto flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-label="New project"
            onClick={() => onNavigate('live')}
          >
            <Icon icon={NewGlyph} size="xsm" color="inherit" />
          </button>
        </div>

        {projects.length === 0 && looseThreads.length === 0 ? (
          <p className="px-2 py-1 text-[13px] text-muted-foreground">Add a project to get started.</p>
        ) : (
          <>
            {projects.map((p) => (
              <ProjectGroup
                key={p.id}
                project={p}
                threads={threadsFor(p.id)}
                activeThreadId={activeThreadId}
                onNavigate={onNavigate}
              />
            ))}
            {looseThreads.length > 0 && (
              <div className="mb-1 mt-2">
                <span className="mb-1 flex items-center gap-2 px-2 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
                  <Icon icon={RepoGlyph} size="xsm" color="secondary" />
                  Recent
                </span>
                {looseThreads.map((t) => (
                  <ThreadLeaf
                    key={t.id}
                    thread={t}
                    active={t.id === activeThreadId}
                    onOpen={() => onNavigate(`thread:${t.id}`)}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Footer account row with help + settings. */}
      <div className="-mx-3 flex flex-col gap-1.5 border-t border-border px-3 pt-2">
        <div className="flex items-center gap-1">
          <button
            className={
              'flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1 text-left ' +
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
