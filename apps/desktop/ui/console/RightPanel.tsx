/**
 * The IDE's right column: lazy worktree files, Git changes, conversations, and the
 * Setup/Run/Terminal strip. Native data comes from scoped Rust filesystem and
 * Git commands; only the browser design harness uses fixtures.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useUser } from '@clerk/react';
import { Button } from '@astryxdesign/core/Button';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { AiReviewGlyph, BackGlyph, ChevronDownGlyph, ChevronRightGlyph, CreatePullRequestGlyph, FileGlyph, FolderGlyph, RefreshGlyph, RepoGlyph, ReviewGlyph, ToolGlyph, WorkGlyph } from '../shared/icons.js';
import { useCadence } from './cadence/CadenceProvider.js';
import { PlanPanel } from './cadence/PlanPanel.js';
import {
  copyWorkspaceEntry,
  createWorkspaceEntry,
  getGitStatus,
  readDirectory,
  renameWorkspaceEntry,
  revealWorkspaceEntry,
  trashWorkspaceEntry,
  type AgentSessionReason,
  type AgentSessionSummary,
  type WorkspaceReviewComment,
} from '../shared/ipc.js';
import { errorMessage } from '../shared/operations.js';
import { AgentSessionsPane } from './agent-sessions/AgentSessionsPane.js';
import { fileIconName, folderIconName, iconUrl, loadIconManifest, type IconManifest } from './material-icons.js';
import type { PlanWorkContext } from '../shared/plan-types.js';
import type { ChangeEntry, FileNode, Repository, Thread } from './workspace-model.js';
import type { UnsavedWorkspaceChange } from './workspace-tabs.js';
import { createGitStatusRefreshController, type GitStatusRefreshController } from './git-status-refresh.js';
import { visibleGitStatus } from './git-change-status.js';
import { WorkspaceReviewPane } from './review/WorkspaceReviewPane.js';
import { useWorkspaceReview, type WorkspaceReview } from './review/useWorkspaceReview.js';
import { canStartReview, startWorkspaceReview } from './review/start-review.js';
import { reviewFindingGroupContext, type ComposerContextItem } from './composer-context.js';
import { LoadingIndicator } from '../shared/LoadingIndicator.js';
import type { WorkspaceReviewFindingGroup } from './review/workspace-review-finding-groups.js';
import { WorkspaceEntryNameDialog, type WorkspaceEntryNameMode } from './WorkspaceEntryNameDialog.js';
import { WorkspaceEntryTrashDialog } from './WorkspaceEntryTrashDialog.js';
import { WorkspaceFileContextMenu, type WorkspaceFileAction, type WorkspaceFileMenuTarget } from './WorkspaceFileContextMenu.js';

function folderName(path: string | null, fallback: string): string {
  if (!path) return fallback;
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized.split('/').filter(Boolean).at(-1) ?? fallback;
}

function nearestFolderName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}

function parentDirectory(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  const divider = normalized.lastIndexOf('/');
  return divider > 0 ? normalized.slice(0, divider) : normalized;
}

/** Toggle chip for the search bar (match case / whole word / regex). */
function SearchToggle({
  label,
  title,
  active,
  underline,
  onClick,
}: {
  label: string;
  title: string;
  active: boolean;
  underline?: boolean;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <Tooltip content={title} hasHoverIndication={false}>
      <button
        type="button"
        aria-label={title}
        aria-pressed={active}
        onClick={onClick}
        className={
          'flex h-5 min-w-[22px] items-center justify-center rounded px-1 text-[11px] leading-none transition-colors duration-(--duration-fast) ' +
          (active ? 'bg-act/25 text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground') +
          (underline ? ' [text-decoration:underline]' : '')
        }
      >
        {label}
      </button>
    </Tooltip>
  );
}

/** Small colored badge for a file's type, like the reference tree. */
function FileBadge({ badge }: { badge?: string }): React.JSX.Element {
  const map: Record<string, { bg: string; fg: string; text: string }> = {
    ts: { bg: '#2f74c0', fg: '#fff', text: 'TS' },
    js: { bg: '#e8c020', fg: '#000', text: 'JS' },
    json: { bg: 'transparent', fg: '#c98a5a', text: '{}' },
    git: { bg: 'transparent', fg: '#f0662e', text: '' },
  };
  const b = badge ? map[badge] : undefined;
  if (!b) return <Icon icon={FileGlyph} size="xsm" color="secondary" />;
  if (b.text === '' || b.bg === 'transparent') {
    return <span className="text-[13px]" style={{ color: b.fg }}>{b.text || '⎇'}</span>;
  }
  return (
    <span
      className="flex h-4 w-4 items-center justify-center rounded-[3px] text-[8px] font-bold"
      style={{ background: b.bg, color: b.fg }}
    >
      {b.text}
    </span>
  );
}

interface TreeNode extends FileNode {
  expanded?: boolean;
  loading?: boolean;
  children?: TreeNode[];
}

type RightPanelTab = 'all' | 'changes' | 'sessions' | 'plan';

/**
 * The two views inside Changes.
 *
 * Deliberately not part of `RightPanelTab`: adding a sixth top-level
 * destination would split one workspace concept across the tab strip, and the
 * strip is already dense. Reached through the Review action at the right of
 * the destination row, which appears only while Changes is open.
 */
type ChangesView = 'files' | 'ai_review';

/**
 * The one action bar under both Changes views, in the order the work happens:
 * ask for an AI review, then open a pull request.
 *
 * Review sits here rather than at the edge of the destination row because it
 * is an action on the changes listed above it, not a sixth destination. There
 * is still exactly one review control: this one.
 *
 * Create a PR is a visual placeholder for a workflow planned for a later
 * release. It intentionally has no callback: that workflow starts only once it
 * has its own approved implementation.
 */
function GitChangeActions({
  reviewLabel,
  reviewIcon,
  reviewPressed,
  reviewDisabled,
  reviewBusy,
  onReview,
}: {
  reviewLabel: string;
  reviewIcon: IconType;
  /** True while the review itself is the view on screen. */
  reviewPressed: boolean;
  reviewDisabled: boolean;
  reviewBusy: boolean;
  onReview: () => void;
}): React.JSX.Element {
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-border bg-sidebar px-3 py-2">
      <Button
        label={reviewLabel}
        icon={<Icon icon={reviewIcon} size="xsm" color="inherit" />}
        size="sm"
        variant="secondary"
        aria-pressed={reviewPressed}
        isDisabled={reviewDisabled}
        isLoading={reviewBusy}
        onClick={onReview}
        className="w-full rounded-compact-control"
      />
      <Button
        label="Create a PR"
        icon={<Icon icon={CreatePullRequestGlyph} size="xsm" color="inherit" />}
        size="sm"
        variant="primary"
        className="w-full rounded-compact-control"
      />
    </div>
  );
}

/**
 * The review control's word, which is also what it will do when pressed.
 *
 * With the file list showing it only navigates. With the review already on
 * screen it runs one, and it has to say so.
 */
function reviewActionLabel(review: WorkspaceReview, isAction: boolean): string {
  if (!isAction) return 'Review';
  if (review.isReviewing) return 'Reviewing\u2026';
  if (review.isPreparing) return 'Preparing\u2026';
  return review.latest ? 'Review again' : 'Run review';
}

function reviewCommentCountLabel(count: number): string {
  return `${count} AI review comment${count === 1 ? '' : 's'}`;
}

interface FileSearchResult {
  path: string;
  name: string;
  relPath: string;
  file: FileNode;
}

interface TerminalOpenRequest {
  id: number;
  cwd: string;
}

const SEARCH_DEBOUNCE_MS = 160;
const SEARCH_ENTRY_LIMIT = 3_000;
const SEARCH_RESULT_LIMIT = 500;
const GIT_REFRESH_INTERVAL_MS = 3_000;

function updateNode(nodes: TreeNode[], path: string, update: (node: TreeNode) => TreeNode): TreeNode[] {
  return nodes.map((node) =>
    node.path === path
      ? update(node)
      : node.children
        ? { ...node, children: updateNode(node.children, path, update) }
      : node,
  );
}

function relativePath(rootPath: string, path: string): string {
  const normalizedRoot = rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedPath = path.replace(/\\/g, '/');
  return normalizedPath.startsWith(`${normalizedRoot}/`)
    ? normalizedPath.slice(normalizedRoot.length + 1)
    : normalizedPath;
}

function createNameMatcher(
  query: string,
  options: { matchCase: boolean; wholeWord: boolean; useRegex: boolean },
): ((name: string) => boolean) | null {
  if (!query.trim()) return null;
  try {
    let pattern = options.useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (options.wholeWord) pattern = `\\b${pattern}\\b`;
    const re = new RegExp(pattern, options.matchCase ? '' : 'i');
    return (name) => re.test(name);
  } catch {
    return () => false;
  }
}

export interface RightPanelProps {
  rootPath: string | null;
  repository: Repository | null;
  thread: Thread | null;
  changesVersion: number;
  /** Bumped only when file names or membership change, never ordinary saves. */
  filesVersion: number;
  /** One-shot request from the completion card to reveal the Git Changes tab. */
  gitChangesRequest?: number;
  /** One-shot request from the completion card to open the AI review. */
  reviewRequest?: number;
  unsavedChanges: UnsavedWorkspaceChange[];
  activeFilePath?: string;
  /**
   * Open one file in the center workspace; folders remain tree-only rows.
   *
   * `split` asks for the file's tab to land in the split pane on that side,
   * which is the same placement the tab strip's own split actions perform.
   */
  onOpenFile: (file: FileNode, options?: { split?: 'left' | 'right' }) => void;
  /** Keep open editors aligned with a path changed by a Files action. */
  onWorkspaceEntryRenamed?: (fromPath: string, entry: FileNode) => void;
  /** Close mutable editors whose backing entry was moved to Trash. */
  onWorkspaceEntryTrashed?: (path: string) => void;
  /** Bump the worktree file and Git views after a completed filesystem change. */
  onWorkspaceFilesChanged?: () => void;
  /** Prevent an action from moving or deleting the document an agent is writing. */
  getWorkspaceEntryStatus?: (path: string) => { dirtyCount: number; agentIsEditing: boolean };
  onOpenChange: (change: ChangeEntry) => void;
  /** Open a finding against the immutable source tree its reviewer saw. */
  onOpenReviewFinding: (request: ReviewFindingOpenRequest) => Promise<void>;
  onOpenUnsavedChange: (change: UnsavedWorkspaceChange) => void;
  /** Called with a new panel width (px) while the left-edge handle is dragged. */
  width: number;
  onResizeWidth: (width: number) => void;
  /** The conversation shown in the center workspace, if any. */
  activeConversationId?: string | null;
  /** Create one blank draft chat. No conversation exists until the first task. */
  onNewConversation: () => void;
  /**
   * Reopen one agent session. Resolves to the reason it failed, or null.
   *
   * Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
   */
  onResumeAgentSession: (
    session: AgentSessionSummary,
    repositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
  /** Start a new session from a previous one, in the chosen destination. */
  onContinueAgentSession: (
    session: AgentSessionSummary,
    destinationAgentId: string,
    repositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
  /** The one destination for every "manage agents" affordance. */
  onManageAgents: () => void;
  /** Terminal session ids currently docked in center workspace tabs. */

  /** Open a terminal instance as an untitled center panel. */
  /** Open a shell terminal as a center tab, rooted at one folder. */
  onOpenTerminal: (cwd: string) => void;
  /** Open the full plan editor for a plan bound to the active worktree. */
  onOpenPlan?: (planId: string) => void;
  /** Plan currently occupying the center workspace, if any. */
  activePlanId?: string | null;
  /** Mount point for that Plan tab's single inspector instance. */
  onPlanInspectorHostChange?: (host: HTMLDivElement | null) => void;
  /** Resolved current plan work for the active worktree, when there is any. */
  planWork?: PlanWorkContext | null;
  /** Insert an unsent plain-text draft into the workspace composer. */
  /** Attach review findings to the composer as removable context. */
  onAttachReviewContext?: (items: readonly ComposerContextItem[]) => void;
  /** Reveal where remembered review-provider approvals can be cleared. */
  onOpenReviewSettings?: () => void;
}

export interface ReviewFindingOpenRequest {
  threadId: string;
  batchId: string;
  reviewedTreeOid: string;
  comment: WorkspaceReviewComment;
  /** Every report rendered on the one consensus card. */
  group: WorkspaceReviewFindingGroup;
}

export function RightPanel({
  rootPath,
  repository,
  thread,
  changesVersion,
  filesVersion,
  gitChangesRequest = 0,
  reviewRequest = 0,
  unsavedChanges,
  activeFilePath,
  onOpenFile,
  onWorkspaceEntryRenamed,
  onWorkspaceEntryTrashed,
  onWorkspaceFilesChanged,
  getWorkspaceEntryStatus,
  onOpenChange,
  onOpenReviewFinding,
  onOpenUnsavedChange,
  width,
  onResizeWidth,
  activeConversationId,
  onNewConversation,
  onResumeAgentSession,
  onContinueAgentSession,
  onManageAgents,
  onOpenTerminal,
  onOpenPlan,
  activePlanId = null,
  onPlanInspectorHostChange,
  planWork = null,
  onAttachReviewContext,
  onOpenReviewSettings,
}: RightPanelProps): React.JSX.Element {
  const { user } = useUser();
  const [tab, setTab] = useState<RightPanelTab>('all');
  const [planView, setPlanView] = useState<'inspector' | 'list'>('list');
  // Remembered per worktree for this session: a person triaging review comments
  // returns to Changes expecting the view they left.
  const [changesView, setChangesView] = useState<ChangesView>('files');
  const [reviewFilterPath, setReviewFilterPath] = useState<string | null>(null);
  const handledGitChangesRequest = useRef(0);
  const handledReviewRequest = useRef(0);
  // The Plan tab is scoped to the repository, so it is present wherever a
  // repository is. The worktree only decides which plan gets pinned on top.
  const { getPlanBinding, getPlanByThread, plans } = useCadence();
  const planForThread = thread ? getPlanByThread(thread.id) : null;
  const selectedPlan = activePlanId
    ? plans.find((candidate) => candidate.id === activePlanId) ?? null
    : null;
  const selectedPlanBinding = activePlanId ? getPlanBinding(activePlanId) : null;
  const planPanelActive = selectedPlan && selectedPlanBinding
    ? {
        planId: selectedPlan.id,
        slug: selectedPlanBinding.slug,
        worktreePath: selectedPlanBinding.worktreePath,
      }
    : planForThread ? {
        planId: planForThread.planId,
        slug: planForThread.binding.slug,
        worktreePath: planForThread.binding.worktreePath,
      } : null;

  // A Plan tab brings its matching inspector into view. Back changes only this
  // local destination and never navigates or unmounts the center document.
  useEffect(() => {
    if (!activePlanId) {
      setPlanView('list');
      return;
    }
    setTab('plan');
    setPlanView('inspector');
  }, [activePlanId]);
  // File search belongs to Files. Its query controls which mutually exclusive
  // Files content view is rendered below the persistent header.
  const [query, setQuery] = useState('');
  const [searchScopePath, setSearchScopePath] = useState<string | null>(null);
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceQuery, setReplaceQuery] = useState('');
  const [includeGlobs, setIncludeGlobs] = useState('');
  const [excludeGlobs, setExcludeGlobs] = useState('');
  const [collapsedSections, setCollapsedSections] = useState<Record<RightPanelTab, boolean>>({
    all: false,
    changes: false,
    sessions: false,
    plan: false,
  });
  const [collapsedChangeFolders, setCollapsedChangeFolders] = useState<Record<string, boolean>>({});
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [icons, setIcons] = useState<IconManifest | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<FileSearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchLimited, setSearchLimited] = useState(false);
  const [fileMenuTarget, setFileMenuTarget] = useState<WorkspaceFileMenuTarget | null>(null);
  const [nameDialog, setNameDialog] = useState<{
    mode: WorkspaceEntryNameMode;
    target: FileNode;
    parentPath: string;
  } | null>(null);
  const [trashTarget, setTrashTarget] = useState<FileNode | null>(null);
  const [fileActionBusy, setFileActionBusy] = useState(false);
  const [fileActionError, setFileActionError] = useState<string | null>(null);
  const [changes, setChanges] = useState<ChangeEntry[]>([]);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [openingReviewCommentId, setOpeningReviewCommentId] = useState<string | null>(null);
  const [reviewFindingOpenError, setReviewFindingOpenError] = useState<string | null>(null);
  const reviewFindingOpenGeneration = useRef(0);
  const asideRef = useRef<HTMLElement>(null);
  const fileMenuTriggerRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const gitRefreshRef = useRef<GitStatusRefreshController | null>(null);

  useEffect(() => {
    if (gitChangesRequest === 0 || gitChangesRequest === handledGitChangesRequest.current) return;
    handledGitChangesRequest.current = gitChangesRequest;
    setTab('changes');
    // A completion card is asking for the file list. Landing on review comments
    // for an earlier version of the work would answer a different question.
    setChangesView('files');
  }, [gitChangesRequest]);

  // Review from the completion card lands on the review itself, not on the
  // file list with a second click still to make.
  useEffect(() => {
    if (reviewRequest === 0 || reviewRequest === handledReviewRequest.current) return;
    handledReviewRequest.current = reviewRequest;
    setTab('changes');
    setReviewFilterPath(null);
    setChangesView('ai_review');
  }, [reviewRequest]);

  // The submode is per worktree. Carrying one worktree's choice into another is
  // how a person ends up reading one task's review beside another task's files.
  useEffect(() => {
    setChangesView('files');
    setReviewFilterPath(null);
    reviewFindingOpenGeneration.current += 1;
    setOpeningReviewCommentId(null);
    setReviewFindingOpenError(null);
  }, [thread?.id]);

  // Material Icon Theme manifest — lazy-loaded once; rows fall back to the
  // neutral lucide glyphs until it resolves.
  useEffect(() => {
    let active = true;
    void loadIconManifest().then((manifest) => { if (active) setIcons(manifest); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setTree([]);
    setTreeError(null);
    setSearchScopePath(null);
    setFileMenuTarget(null);
    setNameDialog(null);
    setTrashTarget(null);
    setFileActionError(null);
    if (!rootPath) return () => { active = false; };
    setTreeLoading(true);
    void readDirectory(rootPath)
      .then((entries) => {
        if (active) setTree(entries);
      })
      .catch((error: unknown) => {
        if (active) setTreeError(errorMessage(error));
      })
      .finally(() => {
        if (active) setTreeLoading(false);
      });
    return () => { active = false; };
  }, [filesVersion, rootPath]);

  useEffect(() => {
    setChanges([]);
    setChangesError(null);
  }, [rootPath]);

  useEffect(() => {
    if (!rootPath || tab !== 'changes') {
      gitRefreshRef.current = null;
      setChangesLoading(false);
      return;
    }

    const controller = createGitStatusRefreshController({
      load: () => {
        setChangesLoading(true);
        setChangesError(null);
        return getGitStatus(rootPath);
      },
      publish: (result) => {
        setChanges(result);
        setChangesLoading(false);
      },
      reject: (error) => {
        setChangesError(errorMessage(error));
        setChangesLoading(false);
      },
      schedule: (delayMs, work) => {
        const timer = window.setTimeout(work, delayMs);
        return () => window.clearTimeout(timer);
      },
      intervalMs: GIT_REFRESH_INTERVAL_MS,
    });
    gitRefreshRef.current = controller;

    const onFocus = (): void => controller.refresh();
    const onVisibilityChange = (): void => {
      if (document.hidden) controller.pause();
      else controller.resume();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (!document.hidden) controller.start();

    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      controller.dispose();
      if (gitRefreshRef.current === controller) gitRefreshRef.current = null;
    };
  }, [changesVersion, rootPath, tab]);

  useEffect(() => {
    let active = true;
    const trimmedQuery = query.trim();
    setSearchError(null);
    setSearchLimited(false);

    if (tab !== 'all' || !rootPath || !trimmedQuery) {
      setSearchResults([]);
      setSearchLoading(false);
      return () => { active = false; };
    }

    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      const matcher = createNameMatcher(trimmedQuery, { matchCase, wholeWord, useRegex });
      if (!matcher) {
        setSearchResults([]);
        setSearchLoading(false);
        return;
      }

      void (async () => {
        const folders = [searchScopePath ?? rootPath];
        const visitedFolders = new Set<string>();
        const results: FileSearchResult[] = [];
        let inspectedEntries = 0;
        let limited = false;

        while (folders.length > 0 && active) {
          const folderPath = folders.shift();
          if (!folderPath || visitedFolders.has(folderPath)) continue;
          visitedFolders.add(folderPath);
          const entries = await readDirectory(folderPath);

          for (const entry of entries) {
            if (!active) return;
            inspectedEntries += 1;
            if (inspectedEntries > SEARCH_ENTRY_LIMIT || results.length >= SEARCH_RESULT_LIMIT) {
              limited = true;
              folders.length = 0;
              break;
            }

            if (entry.kind === 'folder') {
              folders.push(entry.path);
              continue;
            }

            const relPath = relativePath(rootPath, entry.path);
            if (!pathAllowed(relPath)) continue;
            if (!matcher(entry.name) && !matcher(relPath)) continue;
            results.push({ path: entry.path, name: entry.name, relPath, file: entry });
          }
        }

        if (!active) return;
        setSearchResults(results.sort((a, b) => a.relPath.localeCompare(b.relPath)));
        setSearchLimited(limited);
        setSearchError(null);
      })()
        .catch((error: unknown) => {
          if (active) {
            setSearchResults([]);
            setSearchError(errorMessage(error));
          }
        })
        .finally(() => {
          if (active) setSearchLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [excludeGlobs, includeGlobs, matchCase, query, rootPath, searchScopePath, tab, useRegex, wholeWord]);

  useEffect(() => {
    setCollapsedChangeFolders({});
  }, [rootPath, tab]);

  const toggleFolder = async (folder: TreeNode): Promise<void> => {
    if (folder.expanded) {
      setTree((nodes) => updateNode(nodes, folder.path, (node) => ({ ...node, expanded: false })));
      return;
    }
    if (folder.children) {
      setTree((nodes) => updateNode(nodes, folder.path, (node) => ({ ...node, expanded: true })));
      return;
    }
    setTree((nodes) => updateNode(nodes, folder.path, (node) => ({ ...node, loading: true })));
    try {
      const children = await readDirectory(folder.path);
      setTree((nodes) => updateNode(nodes, folder.path, (node) => ({
        ...node, loading: false, expanded: true, children,
      })));
    } catch (error) {
      setTreeError(errorMessage(error));
      setTree((nodes) => updateNode(nodes, folder.path, (node) => ({ ...node, loading: false })));
    }
  };

  const showFileActionError = (error: unknown): void => {
    setFileActionError(errorMessage(error));
  };

  const copyText = (value: string): void => {
    if (!navigator.clipboard?.writeText) {
      setFileActionError('Copying is unavailable in this window.');
      return;
    }
    void navigator.clipboard.writeText(value).catch(showFileActionError);
  };

  const entryStatus = (path: string): { dirtyCount: number; agentIsEditing: boolean } =>
    getWorkspaceEntryStatus?.(path) ?? { dirtyCount: 0, agentIsEditing: false };

  const openFileMenu = (event: React.MouseEvent<HTMLButtonElement>, target: FileNode): void => {
    event.preventDefault();
    event.currentTarget.focus();
    fileMenuTriggerRef.current = event.currentTarget;
    setFileActionError(null);
    setFileMenuTarget({ ...target, x: event.clientX, y: event.clientY });
  };

  const openFileMenuFromKeyboard = (event: React.KeyboardEvent<HTMLButtonElement>, target: FileNode): void => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    fileMenuTriggerRef.current = event.currentTarget;
    setFileActionError(null);
    setFileMenuTarget({ ...target, x: bounds.left, y: bounds.bottom });
  };

  const selectFileAction = (action: WorkspaceFileAction, target: WorkspaceFileMenuTarget): void => {
    const parentPath = target.kind === 'folder' ? target.path : parentDirectory(target.path);
    const protectAgentDocument = (): boolean => {
      if (!entryStatus(target.path).agentIsEditing) return true;
      setFileActionError('Finish the current document task before changing this item.');
      return false;
    };
    switch (action) {
      case 'open-split-right':
        onOpenFile(target, { split: 'right' });
        return;
      case 'open-split-left':
        onOpenFile(target, { split: 'left' });
        return;
      case 'new-file':
        setNameDialog({ mode: 'file', target, parentPath });
        return;
      case 'new-folder':
        setNameDialog({ mode: 'folder', target, parentPath });
        return;
      case 'copy':
        if (thread) void copyWorkspaceEntry(thread.id, target.path).catch(showFileActionError);
        return;
      case 'copy-path':
        copyText(target.path);
        return;
      case 'copy-relative-path':
        if (rootPath) copyText(relativePath(rootPath, target.path));
        return;
      case 'open-terminal':
        // Terminals are center tabs now. The right rail asks for one; it does
        // not own one.
        onOpenTerminal(parentPath);
        return;
      case 'reveal':
        if (thread) void revealWorkspaceEntry(thread.id, target.path).catch(showFileActionError);
        return;
      case 'rename':
        if (protectAgentDocument()) setNameDialog({ mode: 'rename', target, parentPath });
        return;
      case 'delete':
        if (protectAgentDocument()) setTrashTarget(target);
        return;
    }
  };

  const submitEntryName = async (name: string): Promise<void> => {
    if (!nameDialog || !thread || fileActionBusy) return;
    setFileActionBusy(true);
    setFileActionError(null);
    try {
      if (nameDialog.mode === 'rename') {
        if (entryStatus(nameDialog.target.path).agentIsEditing) {
          throw new Error('Finish the current document task before changing this item.');
        }
        const entry = await renameWorkspaceEntry(thread.id, nameDialog.target.path, name);
        onWorkspaceEntryRenamed?.(nameDialog.target.path, entry);
      } else {
        const entry = await createWorkspaceEntry(
          thread.id,
          nameDialog.parentPath,
          name,
          nameDialog.mode === 'file' ? 'file' : 'folder',
        );
        if (entry.kind === 'file') onOpenFile(entry);
      }
      setNameDialog(null);
      onWorkspaceFilesChanged?.();
    } catch (error) {
      showFileActionError(error);
    } finally {
      setFileActionBusy(false);
    }
  };

  const confirmMoveToTrash = async (): Promise<void> => {
    if (!trashTarget || !thread || fileActionBusy) return;
    if (entryStatus(trashTarget.path).agentIsEditing) {
      setFileActionError('Finish the current document task before changing this item.');
      return;
    }
    setFileActionBusy(true);
    setFileActionError(null);
    try {
      await trashWorkspaceEntry(thread.id, trashTarget.path);
      onWorkspaceEntryTrashed?.(trashTarget.path);
      setTrashTarget(null);
      onWorkspaceFilesChanged?.();
    } catch (error) {
      showFileActionError(error);
    } finally {
      setFileActionBusy(false);
    }
  };

  const branch = thread?.branch ?? repository?.baseBranch ?? 'main';
  const rootLabel = repository?.name ?? folderName(rootPath, 'Project');
  const rootMenuTarget: WorkspaceFileMenuTarget | null = rootPath
    ? { name: rootLabel, path: rootPath, kind: 'folder', isRoot: true, x: 0, y: 0 }
    : null;
  const sectionCollapsed = collapsedSections[tab];
  const toggleSection = (): void => {
    setCollapsedSections((current) => ({ ...current, [tab]: !current[tab] }));
  };
  const toggleChangeFolder = (folder: string): void => {
    setCollapsedChangeFolders((current) => ({ ...current, [folder]: !current[folder] }));
  };

  const globToRegExp = (glob: string): RegExp => {
    const body = glob.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`${body}$`, 'i');
  };
  const parseGlobs = (value: string): RegExp[] =>
    value.split(',').map((part) => part.trim()).filter(Boolean).map(globToRegExp);
  const includeRes = parseGlobs(includeGlobs);
  const excludeRes = parseGlobs(excludeGlobs);
  const pathAllowed = (path: string): boolean =>
    (includeRes.length === 0 || includeRes.some((re) => re.test(path))) &&
    !excludeRes.some((re) => re.test(path));

  const renderNodes = (nodes: TreeNode[], depth = 0): React.JSX.Element[] =>
    nodes.flatMap((node) => {
      const row = node.kind === 'folder' ? (
        <button
          type="button"
          key={node.path}
          onClick={() => void toggleFolder(node)}
          onContextMenu={(event) => openFileMenu(event, node)}
          onKeyDown={(event) => openFileMenuFromKeyboard(event, node)}
          className="flex w-full items-center gap-2 rounded-sm py-[5px] pr-2 text-left text-[13px] text-foreground hover:bg-muted"
          style={{ paddingLeft: 8 + depth * 14 }}
          aria-expanded={node.expanded}
        >
          <span className="flex w-3 shrink-0 justify-center text-muted-foreground">
            {node.loading
              ? <LoadingIndicator size="sm" label={`Loading ${node.name}`} visuallyHidden />
              : <Icon icon={node.expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />}
          </span>
          {icons ? (
            <img src={iconUrl(folderIconName(icons, node.name, !!node.expanded))} alt="" className="h-4 w-4 shrink-0" loading="lazy" decoding="async" />
          ) : (
            <Icon icon={FolderGlyph} size="xsm" color="inherit" />
          )}
          <span className="truncate">{node.name}</span>
        </button>
      ) : (
        <button
          type="button"
          key={node.path}
          onClick={() => onOpenFile(node)}
          onContextMenu={(event) => openFileMenu(event, node)}
          onKeyDown={(event) => openFileMenuFromKeyboard(event, node)}
          className={'flex w-full items-center gap-2.5 rounded-sm py-[5px] pr-2 text-left text-[13px] text-foreground ' +
            (activeFilePath === node.path ? 'bg-accent' : 'hover:bg-muted')}
          style={{ paddingLeft: 23 + depth * 14 }}
        >
          <span className="flex w-4 justify-center">
            {icons ? (
              <img src={iconUrl(fileIconName(icons, node.name))} alt="" className="h-4 w-4" loading="lazy" decoding="async" />
            ) : (
              <FileBadge badge={node.badge} />
            )}
          </span>
          <span className="truncate">{node.name}</span>
        </button>
      );
      return node.kind === 'folder' && node.expanded
        ? [row, ...renderNodes(node.children ?? [], depth + 1)]
        : [row];
    });

  type VisibleChange =
    | { source: 'unsaved'; path: string; title: string; status: ChangeEntry['status']; change: UnsavedWorkspaceChange }
    | { source: 'git'; path: string; title: string; status: ChangeEntry['status']; change: ChangeEntry };

  const visibleChanges: VisibleChange[] = (() => {
    if (tab !== 'changes') return [];
    const unsavedPaths = new Set(unsavedChanges.map((change) => change.path));
    return [
      ...unsavedChanges.map((change) => ({
        source: 'unsaved' as const,
        path: change.path,
        title: change.path.split('/').at(-1) ?? change.title,
        status: changes.find((saved) => saved.path === change.path)?.status ?? 'M',
        change,
      })),
      ...changes
        .filter((change) => !unsavedPaths.has(change.path))
        .map((change) => ({
          source: 'git' as const,
          path: change.path,
          title: change.path.split('/').at(-1) ?? change.path,
          status: change.status,
          change,
        })),
    ];
  })();

  // Saved Git paths only. A review describes committed and saved content, so
  // an unsaved editor buffer is not part of what a reviewer was given.
  const savedChangedPaths = useMemo(() => changes.map((change) => change.path), [changes]);
  // Not gated on the Changes destination being open. The tab strip carries this
  // worktree's current review count, and a badge that only appears once you
  // have already looked is a badge that tells you nothing.
  const workspaceReview = useWorkspaceReview({
    threadId: thread?.id ?? null,
    userId: user?.id,
    enabled: !!thread?.worktreePath,
  });

  const openReviewFinding = useCallback(async (group: WorkspaceReviewFindingGroup): Promise<void> => {
    const displayed = workspaceReview.displayed;
    if (!thread || !displayed || openingReviewCommentId) return;
    const comment = group.representative;
    const generation = reviewFindingOpenGeneration.current + 1;
    reviewFindingOpenGeneration.current = generation;
    setOpeningReviewCommentId(comment.id);
    setReviewFindingOpenError(null);
    try {
      await onOpenReviewFinding({
        threadId: thread.id,
        batchId: displayed.id,
        reviewedTreeOid: displayed.treeOid,
        comment,
        group,
      });
    } catch {
      if (generation === reviewFindingOpenGeneration.current) {
        setReviewFindingOpenError("Couldn't open this finding. Try again.");
      }
    } finally {
      if (generation === reviewFindingOpenGeneration.current) {
        setOpeningReviewCommentId(null);
      }
    }
  }, [onOpenReviewFinding, openingReviewCommentId, thread, workspaceReview.displayed]);

  // With the review already on screen the Review control stops being
  // navigation and becomes the action, which is also what decides its word,
  // its glyph, and whether it can be pressed at all. It lives in the action bar
  // below the changes it acts on.
  const reviewIsAction = changesView === 'ai_review' && !!thread?.worktreePath;
  const reviewRunnable = canStartReview(workspaceReview, savedChangedPaths.length)
    && !workspaceReview.isReviewing;
  const openOrRunReview = (): void => {
    if (!reviewIsAction) {
      setChangesView('ai_review');
      return;
    }
    startWorkspaceReview(workspaceReview);
  };

  const changeGroups = visibleChanges.reduce<Record<string, VisibleChange[]>>((groups, change) => {
    const slash = change.path.lastIndexOf('/');
    const folder = slash < 0 ? '.' : change.path.slice(0, slash);
    (groups[folder] ??= []).push(change);
    return groups;
  }, {});

  const openVisibleChange = (change: VisibleChange): void => {
    if (change.source === 'unsaved') {
      onOpenUnsavedChange(change.change);
      return;
    }
    onOpenChange(change.change);
  };

  const tabIcon = (id: RightPanelTab) => {
    if (id === 'all') return FolderGlyph;
    if (id === 'changes') return RepoGlyph;
    if (id === 'plan') return WorkGlyph;
    return ToolGlyph;
  };

  const TabBtn = ({ id, label, badge = 0 }: {
    id: RightPanelTab;
    label: string;
    /** Present only for the latest completed review of the current saved tree. */
    badge?: number;
  }): React.JSX.Element => {
    const labelWithCount = badge > 0 ? `${label}, ${reviewCommentCountLabel(badge)}` : label;
    return (
      <Tooltip content={badge > 0 ? reviewCommentCountLabel(badge) : label} hasHoverIndication={false}>
        <button
          type="button"
          aria-label={labelWithCount}
          onClick={() => {
            // Pressing the destination you are already in is how you get back to
            // its default view, so Changes always has a way home from the review.
            if (id === 'changes' && tab === 'changes') setChangesView('files');
            setTab(id);
          }}
          className={
            'relative flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) ' +
            (tab === id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')
          }
        >
          <Icon icon={tabIcon(id)} size="xsm" color="inherit" />
          {badge > 0 && (
            /* A dot, not a number. At 28px a count is unreadable, and the exact
               figure is one click away inside the destination it belongs to. */
            <span
              aria-hidden="true"
              className="absolute right-1 top-1 h-1.5 w-1.5 rounded-pill bg-primary"
            />
          )}
        </button>
      </Tooltip>
    );
  };

  const renderFileSearchControls = (): React.JSX.Element => (
    <div className="grid shrink-0 grid-cols-[12px_minmax(0,1fr)] gap-x-0.5 gap-y-0.5 px-2 pb-1 pt-1">
        <Tooltip content={replaceOpen ? 'Collapse replace' : 'Expand replace'} hasHoverIndication={false}>
          <button
            type="button"
            aria-label={replaceOpen ? 'Collapse replace' : 'Expand replace'}
            aria-expanded={replaceOpen}
            onClick={() => setReplaceOpen((value) => !value)}
            className="flex h-8 w-3 items-center justify-center text-muted-foreground opacity-75 transition-[color,opacity] duration-(--duration-fast) hover:text-foreground hover:opacity-100"
          >
            <Icon icon={replaceOpen ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
        <div className="flex h-8 min-w-0 items-center gap-1 rounded-sm border border-border bg-background px-2 focus-within:border-border-strong">
          <input
            ref={searchInputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchScopePath && rootPath ? `Search in ${relativePath(rootPath, searchScopePath)}` : 'Search'}
            aria-label="Search files"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
          />
          <SearchToggle label="Aa" title="Match case" active={matchCase} onClick={() => setMatchCase((v) => !v)} />
          <SearchToggle label="ab" title="Match whole word" active={wholeWord} onClick={() => setWholeWord((v) => !v)} underline />
          <SearchToggle label=".*" title="Use regular expression" active={useRegex} onClick={() => setUseRegex((v) => !v)} />
          <Tooltip content="Toggle search details" hasHoverIndication={false}>
            <button
              type="button"
              aria-label="Toggle search details"
              aria-expanded={showFilters}
              onClick={() => setShowFilters((v) => !v)}
              className="flex h-4 min-w-[18px] items-center justify-center px-0.5 text-[12px] leading-none text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground"
            >
              <span className="-translate-y-[3px] leading-none">...</span>
            </button>
          </Tooltip>
        </div>
        {searchScopePath && rootPath && (
          <div className="col-start-2 flex items-center gap-2 px-1 pb-0.5 text-[11px] text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">In {relativePath(rootPath, searchScopePath)}</span>
            <button
              type="button"
              onClick={() => setSearchScopePath(null)}
              className="shrink-0 rounded-sm px-1 text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
            >
              Clear
            </button>
          </div>
        )}
        {replaceOpen && (
          <>
            <span aria-hidden="true" />
            <div className="flex h-8 min-w-0 items-center gap-1 rounded-sm border border-border bg-background px-2 focus-within:border-border-strong">
              <input
                value={replaceQuery}
                onChange={(e) => setReplaceQuery(e.target.value)}
                placeholder="Replace"
                aria-label="Replace files"
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
              />
              <span className="shrink-0 text-[12px] text-muted-foreground">AB</span>
            </div>
          </>
        )}
        {showFilters && (
          <div className="col-start-2 flex flex-col gap-1.5 pt-0.5">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">files to include</span>
              <input
                value={includeGlobs}
                onChange={(e) => setIncludeGlobs(e.target.value)}
                placeholder="e.g. *.ts, src/**"
                className="rounded-sm border border-border bg-background px-2 py-1 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground focus:border-border-strong"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">files to exclude</span>
              <input
                value={excludeGlobs}
                onChange={(e) => setExcludeGlobs(e.target.value)}
                placeholder="e.g. *.test.ts, dist/**"
                className="rounded-sm border border-border bg-background px-2 py-1 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground focus:border-border-strong"
              />
            </label>
          </div>
        )}
    </div>
  );

  const renderSearchResults = (): React.JSX.Element => (
    <div className="flex flex-col">
      {searchLoading && searchResults.length === 0 ? (
        <LoadingIndicator label="Searching files" className="px-2 py-2 text-[13px] text-muted-foreground" />
      ) : searchError ? (
        <p className="px-2 py-2 text-[13px] text-danger" role="alert">{searchError}</p>
      ) : searchResults.length === 0 ? (
        <p className="px-2 py-2 text-[13px] text-muted-foreground">No files match your search.</p>
      ) : (
        <>
          {searchLimited && (
            <p className="px-2 py-1.5 text-[12px] text-muted-foreground">Showing first {SEARCH_RESULT_LIMIT} matching files.</p>
          )}
          {searchResults.map((result) => (
            <button
              type="button"
              key={result.path}
              title={result.relPath}
              onClick={() => onOpenFile(result.file)}
              onContextMenu={(event) => openFileMenu(event, result.file)}
              onKeyDown={(event) => openFileMenuFromKeyboard(event, result.file)}
              className={'flex w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-left text-[13px] text-foreground ' +
                (activeFilePath === result.path ? 'bg-accent' : 'hover:bg-muted')}
            >
              <span className="flex w-4 shrink-0 justify-center">
                {icons ? (
                  <img src={iconUrl(fileIconName(icons, result.name))} alt="" className="h-4 w-4" loading="lazy" decoding="async" />
                ) : (
                  <FileBadge badge={result.file.badge} />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{result.name}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{result.relPath}</span>
              </span>
            </button>
          ))}
        </>
      )}
    </div>
  );

  // Drag the left edge to resize the existing files rail.
  // This rail behavior predates the center-split feature and remains separate.
  const startWidthDrag = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault();
      const root = document.getElementById('root');
      if (root) root.dataset.resizing = 'true';
      const onMove = (moveEvent: PointerEvent): void => {
        onResizeWidth(Math.min(640, Math.max(260, window.innerWidth - moveEvent.clientX)));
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
    },
    [onResizeWidth],
  );

  return (
    <aside
      ref={asideRef}
      className="relative flex min-h-0 flex-col border-l border-border bg-sidebar"
    >
      {/* Existing left-edge files-rail handle. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize files panel"
        onPointerDown={startWidthDrag}
        className="absolute -left-[3px] top-0 z-20 h-full w-1.5 cursor-col-resize after:absolute after:content-[''] after:inset-y-0 after:left-1/2 after:w-[3px] after:-translate-x-1/2 after:bg-transparent after:transition-colors hover:after:bg-text-primary/30"
      />
      {/* Panel destinations */}
      <header className="flex items-center gap-1.5 px-3 py-2">
        <TabBtn id="all" label="All files" />
        <TabBtn id="changes" label="Changes" badge={workspaceReview.currentCommentCount} />
        <TabBtn id="sessions" label="Agent sessions" />
        {repository && <TabBtn id="plan" label="Plan" />}
      </header>

      {/* Agent sessions owns its own scroller so a long history can be paged
          without measuring a shared container. */}
      {tab === 'plan' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {activePlanId && planView === 'inspector' ? (
            <>
              <div className="flex h-9 shrink-0 items-center border-b border-border px-2">
                <button
                  type="button"
                  aria-label="All plans"
                  onClick={() => setPlanView('list')}
                  className="flex h-7 items-center gap-1.5 rounded-sm px-2 type-button text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                  <Icon icon={BackGlyph} size="xsm" color="inherit" />
                  <span>All plans</span>
                </button>
              </div>
              <div ref={onPlanInspectorHostChange} className="min-h-0 flex-1 overflow-hidden" />
            </>
          ) : (
            <PlanPanel
              repository={repository}
              activePlan={planPanelActive}
              work={planWork?.planId === planPanelActive?.planId ? planWork : null}
              onOpenPlan={(planId) => {
                if (planId === activePlanId) setPlanView('inspector');
                onOpenPlan?.(planId);
              }}
            />
          )}
        </div>
      ) : tab === 'sessions' ? (
        <AgentSessionsPane
          repositoryId={repository?.id ?? null}
          threadId={thread?.id ?? null}
          activeConversationId={activeConversationId ?? null}
          onResume={onResumeAgentSession}
          onContinue={onContinueAgentSession}
          onNewSession={onNewConversation}
          onManageAgents={onManageAgents}
        />
      ) : tab === 'changes' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {changesView === 'ai_review' ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <WorkspaceReviewPane
                review={workspaceReview}
                hasWorktree={!!thread?.worktreePath}
                changedPaths={savedChangedPaths}
                hasUnsavedBuffers={unsavedChanges.length > 0}
                filterPath={reviewFilterPath}
                onClearFilter={() => setReviewFilterPath(null)}
                onOpenFinding={openReviewFinding}
                openingCommentId={openingReviewCommentId}
                findingOpenError={reviewFindingOpenError}
                onSendToComposer={(findings) =>
                  onAttachReviewContext?.(findings.map(reviewFindingGroupContext))}
                onOpenSettings={() => onOpenReviewSettings?.()}
                onExitReview={() => setChangesView('files')}
              />
            </div>
          ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {changesLoading && visibleChanges.length === 0 ? (
              <LoadingIndicator label="Loading changes" className="px-2 py-2 text-[13px] text-muted-foreground" />
            ) : changesError && visibleChanges.length === 0 ? (
              <p className="px-2 py-2 text-[13px] text-danger" role="alert">{changesError}</p>
            ) : visibleChanges.length === 0 ? (
              <div className="grid min-h-40 place-items-center text-center text-[13px] text-muted-foreground">
                <span>No changes in this worktree.</span>
              </div>
            ) : (
              <div className="flex flex-col">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title={rootPath ?? rootLabel}
                    onClick={toggleSection}
                    onContextMenu={rootMenuTarget ? (event) => openFileMenu(event, rootMenuTarget) : undefined}
                    onKeyDown={rootMenuTarget ? (event) => openFileMenuFromKeyboard(event, rootMenuTarget) : undefined}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
                    aria-expanded={!sectionCollapsed}
                  >
                    <span className="flex w-3 shrink-0 justify-center">
                      <Icon icon={sectionCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
                    </span>
                    <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                    <span className="truncate">{rootLabel}</span>
                  </button>
                  <Tooltip content="Refresh working tree" hasHoverIndication={false}>
                    <button
                      type="button"
                      aria-label="Refresh working tree"
                      onClick={() => gitRefreshRef.current?.refresh()}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground"
                    >
                      {changesLoading
                        ? <LoadingIndicator size="sm" label="Refreshing working tree" visuallyHidden />
                        : <Icon icon={RefreshGlyph} size="xsm" color="inherit" />}
                    </button>
                  </Tooltip>
                </div>
                {!sectionCollapsed && Object.entries(changeGroups).map(([folder, entries]) => {
                  const folderCollapsed = collapsedChangeFolders[folder] ?? false;
                  return (
                    <section key={folder}>
                      {folder !== '.' && (
                        <button
                          type="button"
                          title={folder}
                          onClick={() => toggleChangeFolder(folder)}
                          className="flex w-full items-center gap-2 rounded-sm py-1.5 pr-2 text-left text-[13px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
                          style={{ paddingLeft: 24 }}
                          aria-expanded={!folderCollapsed}
                        >
                          <span className="flex w-3 shrink-0 justify-center">
                            <Icon icon={folderCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
                          </span>
                          {icons ? (
                            <img src={iconUrl(folderIconName(icons, nearestFolderName(folder), !folderCollapsed))} alt="" className="h-4 w-4 shrink-0" loading="lazy" decoding="async" />
                          ) : (
                            <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                          )}
                          <span className="min-w-0 truncate">{nearestFolderName(folder)}</span>
                        </button>
                      )}
                      {!folderCollapsed && entries.map((change) => {
                        const visibleStatus = visibleGitStatus(change.status);
                        const reviewCount = workspaceReview.countsByPath[change.path] ?? 0;
                        return (
                          /* A row with two destinations: the file itself, and
                             what the reviewers said about it. Two buttons in a
                             container rather than one, so both are reachable by
                             keyboard and neither is nested inside the other. */
                          <div
                            key={`${change.source}:${change.path}`}
                            className="group/change flex w-full items-center gap-2 rounded-sm py-1.5 pr-2 text-[13px] text-foreground hover:bg-muted"
                            style={{ paddingLeft: folder === '.' ? 23 : 37 }}
                          >
                            <button
                              type="button"
                              onClick={() => openVisibleChange(change)}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:underline"
                            >
                              <span className="flex w-4 shrink-0 justify-center">
                                {icons ? (
                                  <img src={iconUrl(fileIconName(icons, change.title))} alt="" className="h-4 w-4" loading="lazy" decoding="async" />
                                ) : (
                                  <FileBadge />
                                )}
                              </span>
                              <span className="min-w-0 truncate">{change.title}</span>
                            </button>
                            {reviewCount > 0 && (
                              <button
                                type="button"
                                aria-label={`${reviewCount} AI review comment${reviewCount === 1 ? '' : 's'} on ${change.path}`}
                                onClick={() => {
                                  setReviewFilterPath(change.path);
                                  setChangesView('ai_review');
                                }}
                                className="shrink-0 rounded-compact-control px-1 type-micro text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground"
                              >
                                {reviewCount}
                              </button>
                            )}
                            <span className={`shrink-0 font-medium ${visibleStatus.className}`}>{visibleStatus.label}</span>
                          </div>
                        );
                      })}
                    </section>
                  );
                })}
              </div>
            )}
          </div>
          )}
          <GitChangeActions
            reviewLabel={reviewActionLabel(workspaceReview, reviewIsAction)}
            reviewIcon={reviewIsAction ? AiReviewGlyph : ReviewGlyph}
            reviewPressed={changesView === 'ai_review'}
            reviewDisabled={reviewIsAction && !reviewRunnable}
            reviewBusy={workspaceReview.isReviewing || workspaceReview.isPreparing}
            onReview={openOrRunReview}
          />
        </div>
      ) : (
        <>
          {tab === 'all' && renderFileSearchControls()}
          {tab === 'all' && fileActionError && !nameDialog && !trashTarget && (
            <p className="mx-2 rounded-sm border border-destructive/30 px-3 py-2 text-[12px] text-foreground" role="alert">
              {fileActionError}
            </p>
          )}
          {/* Lazy file tree: only the root is fetched on thread selection; each
             folder reads one additional level when expanded. */}
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {tab === 'all' && query.trim() ? (
            renderSearchResults()
          ) : (
          <div className="flex flex-col">
            <button
              type="button"
              title={rootPath ?? rootLabel}
              onClick={toggleSection}
              onContextMenu={rootMenuTarget ? (event) => openFileMenu(event, rootMenuTarget) : undefined}
              onKeyDown={rootMenuTarget ? (event) => openFileMenuFromKeyboard(event, rootMenuTarget) : undefined}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
              aria-expanded={!sectionCollapsed}
            >
              <span className="flex w-3 shrink-0 justify-center">
                <Icon icon={sectionCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
              </span>
              <Icon icon={FolderGlyph} size="xsm" color="inherit" />
              <span className="truncate">{rootLabel}</span>
            </button>
            {!sectionCollapsed && (
              treeLoading ? (
                <LoadingIndicator label="Loading files" className="px-2 py-2 text-[13px] text-muted-foreground" />
              ) : treeError ? (
                <p className="px-2 py-2 text-[13px] text-danger" role="alert">{treeError}</p>
              ) : tree.length === 0 ? (
                <p className="px-2 py-2 text-[13px] text-muted-foreground">
                  {rootPath ? 'This worktree is empty.' : 'Files appear here once a repository is connected.'}
                </p>
              ) : renderNodes(tree)
            )}
          </div>
          )}
          </div>
        </>
      )}

      <WorkspaceFileContextMenu
        target={fileMenuTarget}
        trigger={() => fileMenuTriggerRef.current}
        onAction={selectFileAction}
        onDismiss={() => setFileMenuTarget(null)}
      />
      <WorkspaceEntryNameDialog
        mode={nameDialog?.mode ?? null}
        initialName={nameDialog?.mode === 'rename' ? nameDialog.target.name : ''}
        busy={fileActionBusy}
        error={nameDialog ? fileActionError : null}
        onClose={() => {
          if (!fileActionBusy) {
            setNameDialog(null);
            setFileActionError(null);
          }
        }}
        onSubmit={(name) => void submitEntryName(name)}
      />
      <WorkspaceEntryTrashDialog
        entryName={trashTarget?.name ?? null}
        dirtyCount={trashTarget ? entryStatus(trashTarget.path).dirtyCount : 0}
        busy={fileActionBusy}
        error={trashTarget ? fileActionError : null}
        onClose={() => {
          if (!fileActionBusy) {
            setTrashTarget(null);
            setFileActionError(null);
          }
        }}
        onConfirm={() => void confirmMoveToTrash()}
      />
    </aside>
  );
}
