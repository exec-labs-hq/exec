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
import type { SessionState } from '../shared/events.js';
import {
  ChevronDownGlyph,
  HelpGlyph,
  NewGlyph,
  RepoGlyph,
  SearchRowGlyph,
  SettingsGlyph,
  ThreadsGlyph,
  WorkspacesRowGlyph,
} from '../shared/icons.js';
import { WorkspaceSwitcher, type WorkspaceMode } from './WorkspaceSwitcher.js';
import type { Project, VoiceThread, Workspace } from './workspace-model.js';

export interface SidebarProps {
  mode: WorkspaceMode;
  onModeChange: (mode: WorkspaceMode) => void;
  workspace: Workspace;
  activeThreadId: string | null;
  liveId: string | null;
  state: SessionState;
  activePage: string;
  onNavigate: (target: string) => void;
  onCollapse: () => void;
}

// --- shared row styles ----------------------------------------------------------

/** Top-level action row (Create/Search/Workspaces): icon + label, dim → bright. */
const ACTION_ROW =
  'flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left ' +
  'text-[13.5px] text-text-dim transition-colors duration-(--dur-fade) ' +
  'hover:bg-surface-raised hover:text-text-primary';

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
        'text-[13px] transition-colors duration-(--dur-fade) ' +
        (active
          ? 'bg-surface-raised-strong text-text-primary'
          : 'text-text-dim hover:bg-surface-raised hover:text-text-primary')
      }
    >
      <Icon icon={ThreadsGlyph} size="xsm" color={active ? 'primary' : 'secondary'} />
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
      <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-raised">
        <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-[4px]"
          style={{ background: project.color ?? 'var(--color-text-dim)' }}
        />
        <span className="truncate text-[13.5px] font-medium text-text-primary">{project.name}</span>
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
  liveId,
  state,
  activePage,
  onNavigate,
  onCollapse,
}: SidebarProps): React.JSX.Element {
  const { projects, repositories, threads } = workspace;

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

  return (
    // Clip container: this <aside> IS the grid column, so collapsing the rail
    // (--col-side:0) must shrink it to nothing. All chrome (padding, border,
    // gap) lives on the inner fixed-width track below; the aside carries only
    // min-w-0 + overflow-hidden so a 0px column truly clips to zero (padding on
    // the aside itself would keep a ~20px sliver via border-box and leak the
    // Work/Code icon over the editor).
    <aside className="sidebar min-w-0 overflow-hidden bg-surface-panel">
      <div className="flex h-full min-h-0 w-[248px] flex-col gap-2 border-r border-stroke px-2.5 pb-2.5">
        {/* 5px of breathing room so the Work/Code toggle clears the macOS
            traffic-light band, mirroring the title-bar toggle's left inset. */}
        <div className="mt-[5px]">
          <WorkspaceSwitcher mode={mode} onChange={onModeChange} />
        </div>

      {/* Primary actions. */}
      <div className="flex flex-col gap-0.5">
        <button className={ACTION_ROW} onClick={() => onNavigate('live')}>
          <Icon icon={NewGlyph} size="sm" color="secondary" />
          New
        </button>
        <button className={ACTION_ROW} onClick={() => onNavigate('search')}>
          <Icon icon={SearchRowGlyph} size="sm" color="secondary" />
          Search
        </button>
        <button className={ACTION_ROW} onClick={() => onNavigate('live')}>
          <Icon icon={WorkspacesRowGlyph} size="sm" color="secondary" />
          Workspaces
        </button>
      </div>

      {/* Live-now chip: only while a session is on foot. */}
      {liveId !== null && (
        <button
          className="group flex items-center gap-2 rounded-lg border border-stroke px-2.5 py-2 text-left"
          data-state={state}
          onClick={() => onNavigate('live')}
        >
          <span
            className={
              'h-2 w-2 rounded-full bg-accent-listen ' +
              'group-data-[state=thinking]:bg-accent-agent group-data-[state=speaking]:bg-accent-agent ' +
              'group-data-[state=acting]:bg-accent-act ' +
              'animate-[live-breathe_1200ms_ease-in-out_infinite]'
            }
          />
          <span className="text-[13px] text-text-primary">Live now</span>
          <span className="ml-auto text-[11px] uppercase tracking-wide text-text-dim">
            {state.replace(/_/g, ' ')}
          </span>
        </button>
      )}

      {/* Projects tree — the scroll region. */}
      <div className="mt-1 flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="mb-1 flex items-center gap-2 px-2">
          <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-text-dim">
            Projects
          </span>
          <button
            className="ml-auto text-text-dim hover:text-text-primary"
            aria-label="New project"
            onClick={() => onNavigate('live')}
          >
            <Icon icon={NewGlyph} size="xsm" color="secondary" />
          </button>
        </div>

        {projects.length === 0 && looseThreads.length === 0 ? (
          <p className="px-2 py-1 text-[13px] text-text-dim">Add a project to get started.</p>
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
                <span className="mb-1 flex items-center gap-2 px-2 text-[11px] font-medium uppercase tracking-[0.06em] text-text-dim">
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

      {/* Footer: collapse-to-pill (when live), then the account row (avatar +
          name → Profile) on the left with help + settings on the right. */}
      <div className="flex flex-col gap-1.5 border-t border-stroke pt-2">
        {liveId !== null && (
          <button
            className="self-start rounded-md px-2 py-1 text-[12px] text-text-dim hover:bg-surface-raised hover:text-text-primary"
            onClick={onCollapse}
          >
            Collapse to pill
          </button>
        )}
        <div className="flex items-center gap-1">
          <button
            className={
              'flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1 text-left ' +
              'transition-colors duration-(--dur-fade) hover:bg-surface-raised ' +
              (activePage === 'profile' ? 'bg-surface-raised' : '')
            }
            aria-label="Profile"
            onClick={() => onNavigate('profile')}
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#2f6b45] text-[11px] font-semibold text-white">
              A
            </span>
            <span className="truncate text-[13px] font-medium text-text-primary">A Maajith</span>
          </button>
          <button
            className="rounded-md p-1.5 text-text-dim hover:bg-surface-raised hover:text-text-primary"
            aria-label="Help"
            onClick={() => onNavigate('live')}
          >
            <Icon icon={HelpGlyph} size="sm" color="secondary" />
          </button>
          <button
            className={`rounded-md p-1.5 hover:bg-surface-raised ${activePage === 'settings' ? 'bg-surface-raised' : ''}`}
            aria-label="Settings"
            onClick={() => onNavigate('settings')}
          >
            <Icon icon={SettingsGlyph} size="sm" color="secondary" />
          </button>
        </div>
      </div>
      </div>
    </aside>
  );
}
