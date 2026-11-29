import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import type { Repository, Workspace } from '../../../entities/workspace/model/workspace.js';
import type { KeepAwakeMode } from '../../resources/public.js';
import type { SettingsTab } from '../../settings/public.js';

/** App-level controls the sidebar hosts: the Inbox row and the account menu's preferences. */
export interface SidebarShortcuts {
  /** The Inbox destination is the open page. */
  inboxActive: boolean;
  onOpenInbox: () => void;
  onOpenUsage: () => void;
  themeMode: 'light' | 'dark';
  onToggleTheme: () => void;
  /** Absent while voice input is off, which hides the action. */
  voice?: { live: boolean; onToggle: () => void };
  /** The hold itself is owned by the shell, so it outlives this menu. */
  keepAwake: { supported: boolean; mode: KeepAwakeMode; active?: boolean; onChange: (mode: KeepAwakeMode) => void };
}

/** Temporary public contract while Console callers are migrated. */
export interface SidebarProps {
  workspace: Workspace;
  accountId?: string | null;
  onBotIdentitySaved?: () => void;
  activeThreadId: string | null;
  selectedRepositoryId: string | null;
  activeTaskConversationId: string | null;
  activePage: string;
  /** Increments when explicit Bot return navigation asks the sidebar to expand the Bots list. */
  revealTasksRequest?: number;
  /** On a Settings route the sidebar lists the settings sections instead of the workspace navigation. */
  settings?: { activeTab: SettingsTab; onTabChange: (tab: SettingsTab) => void; onClose: () => void };
  /** Inbox, theme, usage, voice and keep-awake controls. Absent hides them. */
  shortcuts?: SidebarShortcuts;
  /** Icon-only rail shown while the sidebar is toggled closed. */
  collapsed?: boolean;
  /** Expands the sidebar; used by the collapsed rail's Projects, Earlier tasks, and Bots entries. */
  onExpand?: () => void;
  width: number;
  onResizeWidth: (width: number) => void;
  onNavigate: (target: string) => void;
  onRepositoryAction: (action: RepositoryAction) => void;
  onStartRepositoryWork: (repositoryId: string) => void;
  onRemoveThread: (threadId: string) => void;
  onDeleteRepository: (repositoryId: string) => void;
  taskState: SidebarTaskState;
  onOpenTask: (conversationId: string) => void;
  onArchiveTask?: (conversationId: string) => void | Promise<void>;
  onLoadMoreTasks?: () => void;
  /** Opens identity editing for a personal bot. Absent hides the row edit entry. */
  onEditBot?: (conversationId: string) => void;
  onOpenLoopRun?: (loopId: string, runId: string) => void;
  onOpenOrchestrationConversation?: (threadId: string, conversationId: string) => void;
  onWorkspaceRefresh?: (workspace: Workspace) => void;
}

export type RepositoryAction = 'open' | 'github' | 'quick-start';

export interface SidebarTaskState {
  tasks: TaskSummary[];
  nextCursor: string | null;
}

export interface SidebarPanels {
  repositoriesCollapsed: boolean;
  tasksCollapsed: boolean;
}

export const DEFAULT_PANELS: SidebarPanels = { repositoriesCollapsed: true, tasksCollapsed: false };

export const ACTION_ROW =
  'flex w-full cursor-pointer items-center gap-2.5 rounded-sm px-2 py-1.5 text-left ' +
  'text-[13px] text-muted-foreground transition-colors duration-(--duration-fast) ' +
  'interactive-surface hover:text-foreground';

/** Icon-only variant of ACTION_ROW for the collapsed rail. */
export const ACTION_ROW_COLLAPSED =
  'relative mx-auto flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-sm ' +
  'text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground';

export const PANEL_SECTION =
  'grid overflow-hidden transition-[grid-template-rows,flex-grow,flex-basis,max-height,min-height,opacity] duration-(--duration-wake) ease-(--motion-ease-standard)';

export const PANEL_HEADER =
  'flex h-6 min-w-0 items-center gap-1.5 rounded-sm pl-0 pr-1.5 text-left text-[12px] font-semibold ' +
  'text-muted-foreground outline-none transition-colors duration-(--duration-fast) ' +
  'focus-visible:ring-2 focus-visible:ring-ring/70';

export const COLLAPSED_COUNT =
  'ml-1 rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground';

export type SidebarRepository = Repository;
