/**
 * The IDE's right column: lazy worktree files, Git changes, conversations, and the
 * Setup/Run/Terminal strip. Native data comes from scoped Rust filesystem and
 * Git commands; only the browser design harness uses fixtures.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, ChevronRightGlyph, ConversationsGlyph, EndGlyph, ExpandComposerGlyph, FileGlyph, FolderGlyph, NewGlyph, RefreshGlyph, RepoGlyph, SearchRowGlyph } from '../shared/icons.js';
import { getGitStatus, readDirectory, type ConversationListItem } from '../shared/ipc.js';
import { ConversationsPane } from './ConversationsPane.js';
import { errorMessage } from '../shared/operations.js';
import { fileIconName, folderIconName, iconUrl, loadIconManifest, type IconManifest } from './material-icons.js';
import type { ChangeEntry, FileNode, Repository, Thread } from './workspace-model.js';
import type { UnsavedWorkspaceChange } from './workspace-tabs.js';
import { TerminalPane, closeTerminalSession, createTerminalSessionId } from './editor/TerminalPane.js';
import { createGitStatusRefreshController, type GitStatusRefreshController } from './git-status-refresh.js';
import { visibleGitStatus } from './git-change-status.js';

interface TerminalStripSession {
  id: string;
  title: number;
}

function worktreeName(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return (normalized.split('/').filter(Boolean).at(-1) ?? 'terminal').toLowerCase();
}

function folderName(path: string | null, fallback: string): string {
  if (!path) return fallback;
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized.split('/').filter(Boolean).at(-1) ?? fallback;
}

function nearestFolderName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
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
    <button
      type="button"
      title={title}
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

type RightPanelTab = 'all' | 'search' | 'changes' | 'conversations';

interface FileSearchResult {
  path: string;
  name: string;
  relPath: string;
  file: FileNode;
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
  unsavedChanges: UnsavedWorkspaceChange[];
  activeFilePath?: string;
  /** Open one file in the center workspace; folders remain tree-only rows. */
  onOpenFile: (file: FileNode) => void;
  onOpenChange: (change: ChangeEntry) => void;
  onOpenUnsavedChange: (change: UnsavedWorkspaceChange) => void;
  /** Called with a new panel width (px) while the left-edge handle is dragged. */
  onResizeWidth: (width: number) => void;
  /** The conversation shown in the center workspace, if any. */
  activeConversationId?: string | null;
  /** Bumped whenever durable conversation metadata may have changed. */
  conversationsVersion: number;
  /** Open or focus exactly one center tab for a saved conversation. */
  onOpenConversation: (item: ConversationListItem) => void;
  /** Create one blank draft chat. No conversation exists until the first task. */
  onNewConversation: () => void;
  /** Terminal session ids currently docked in center workspace tabs. */
  expandedTerminalIds: ReadonlySet<string>;
  /** Open a terminal instance as an untitled center panel. */
  onExpandTerminal: (terminalId: string, title: string, threadId: string, cwd: string) => void;
}

export function RightPanel({
  rootPath,
  repository,
  thread,
  changesVersion,
  unsavedChanges,
  activeFilePath,
  onOpenFile,
  onOpenChange,
  onOpenUnsavedChange,
  onResizeWidth,
  activeConversationId,
  conversationsVersion,
  onOpenConversation,
  onNewConversation,
  expandedTerminalIds,
  onExpandTerminal,
}: RightPanelProps): React.JSX.Element {
  const [tab, setTab] = useState<RightPanelTab>('all');
  // File-search state is owned by the Search tab, not layered over Files.
  const [query, setQuery] = useState('');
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
    search: false,
    changes: false,
    conversations: false,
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
  const [changes, setChanges] = useState<ChangeEntry[]>([]);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  /** Terminal instances, the active one, and whether the strip is open. */
  const [terminals, setTerminals] = useState<TerminalStripSession[]>(() => [
    { id: createTerminalSessionId(), title: 1 },
  ]);
  const [activeTerminal, setActiveTerminal] = useState<string>(() => terminals[0]?.id ?? '');
  const [terminalCollapsed, setTerminalCollapsed] = useState(true);
  /** Terminal content height in px, drag-resizable while expanded. */
  const [bottomH, setBottomH] = useState(280);
  const asideRef = useRef<HTMLElement>(null);
  const gitRefreshRef = useRef<GitStatusRefreshController | null>(null);
  const terminalThreadIdRef = useRef(thread?.id ?? null);

  // A terminal is owned by one thread worktree.
  // A thread switch must not retain a shell, scrollback, or cwd from another thread.
  useEffect(() => {
    const nextThreadId = thread?.id ?? null;
    if (terminalThreadIdRef.current === nextThreadId) return;
    terminals.forEach((terminal) => closeTerminalSession(terminal.id));
    const replacement = { id: createTerminalSessionId(), title: 1 };
    setTerminals([replacement]);
    setActiveTerminal(replacement.id);
    setTerminalCollapsed(true);
    terminalThreadIdRef.current = nextThreadId;
  }, [thread?.id]);

  // Material Icon Theme manifest — lazy-loaded once; rows fall back to the
  // neutral lucide glyphs until it resolves.
  useEffect(() => {
    let active = true;
    void loadIconManifest().then((manifest) => { if (active) setIcons(manifest); });
    return () => { active = false; };
  }, []);

  const addTerminal = (): void => {
    setTerminals((items) => {
      const title = (items.at(-1)?.title ?? 0) + 1;
      const next = { id: createTerminalSessionId(), title };
      setActiveTerminal(next.id);
      return [...items, next];
    });
    setTerminalCollapsed(false);
  };

  const killTerminal = (id: string): void => {
    setTerminals((items) => {
      // Always keep at least one terminal open.
      if (items.length <= 1) return items;
      closeTerminalSession(id);
      const remaining = items.filter((value) => value.id !== id);
      setActiveTerminal((current) => (current === id ? remaining.at(-1)?.id ?? current : current));
      return remaining;
    });
  };

  // Drag the LEFT edge to resize the whole panel: width grows as the pointer
  // moves left (panel is anchored to the window's right edge). Listeners live
  // on window so the drag survives the pointer leaving the 6px handle.
  const startWidthDrag = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      const root = document.getElementById('root');
      if (root) root.dataset.resizing = 'true';
      const onMove = (ev: PointerEvent) => {
        onResizeWidth(Math.min(640, Math.max(260, window.innerWidth - ev.clientX)));
      };
      const stop = () => {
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

  // Drag the divider above the terminal to resize the bottom panel height.
  const startBottomDrag = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const onMove = (ev: PointerEvent) => {
      const rect = asideRef.current?.getBoundingClientRect();
      if (!rect) return;
      // Subtract the ~41px tab strip so bottomH tracks the content area only.
      setBottomH(Math.min(rect.height - 180, Math.max(96, rect.bottom - ev.clientY - 41)));
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      document.body.style.cursor = '';
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    document.body.style.cursor = 'row-resize';
  }, []);
  useEffect(() => {
    let active = true;
    setTree([]);
    setTreeError(null);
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
  }, [rootPath]);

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

    if (tab !== 'search' || !rootPath || !trimmedQuery) {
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
        const folders = [rootPath];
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
  }, [excludeGlobs, includeGlobs, matchCase, query, rootPath, tab, useRegex, wholeWord]);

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

  const branch = thread?.branch ?? repository?.baseBranch ?? 'main';
  const rootLabel = repository?.name ?? folderName(rootPath, 'Repository');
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
          className="flex w-full items-center gap-2 rounded-sm py-[5px] pr-2 text-left text-[13px] text-foreground hover:bg-muted"
          style={{ paddingLeft: 8 + depth * 14 }}
          aria-expanded={node.expanded}
        >
          <span className="flex w-3 shrink-0 justify-center text-muted-foreground">
            {node.loading ? '…' : <Icon icon={node.expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />}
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
    if (id === 'search') return SearchRowGlyph;
    if (id === 'changes') return RepoGlyph;
    return ConversationsGlyph;
  };

  const TabBtn = ({ id, label }: { id: RightPanelTab; label: string }): React.JSX.Element => (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => setTab(id)}
      className={
        'relative flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) ' +
        (tab === id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')
      }
    >
      <Icon icon={tabIcon(id)} size="xsm" color="inherit" />
    </button>
  );

  const renderSearchPane = (): React.JSX.Element => (
    <div className="flex min-h-full flex-col gap-1.5 pt-1">
      <div className="grid grid-cols-[12px_minmax(0,1fr)] gap-x-0.5 gap-y-0.5 px-2 pb-2">
        <button
          type="button"
          aria-label={replaceOpen ? 'Collapse replace' : 'Expand replace'}
          aria-expanded={replaceOpen}
          onClick={() => setReplaceOpen((value) => !value)}
          className="flex h-8 w-3 items-center justify-center text-muted-foreground opacity-75 transition-[color,opacity] duration-(--duration-fast) hover:text-foreground hover:opacity-100"
        >
          <Icon icon={replaceOpen ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </button>
        <div className="flex h-8 min-w-0 items-center gap-1 rounded-sm border border-border bg-background px-2 focus-within:border-border-strong">
          <input
            autoFocus={tab === 'search'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            aria-label="Search files"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
          />
          <SearchToggle label="Aa" title="Match case" active={matchCase} onClick={() => setMatchCase((v) => !v)} />
          <SearchToggle label="ab" title="Match whole word" active={wholeWord} onClick={() => setWholeWord((v) => !v)} underline />
          <SearchToggle label=".*" title="Use regular expression" active={useRegex} onClick={() => setUseRegex((v) => !v)} />
        </div>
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
        <span aria-hidden="true" />
        <div className="flex justify-end">
          <button
            type="button"
            aria-label="Toggle search details"
            aria-expanded={showFilters}
            onClick={() => setShowFilters((v) => !v)}
            className="flex h-4 min-w-[18px] items-center justify-center px-0.5 text-[12px] leading-none text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground"
          >
            <span className="-translate-y-[3px] leading-none">...</span>
          </button>
        </div>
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
      <div className="flex flex-col">
        {!query.trim() ? null : searchLoading && searchResults.length === 0 ? (
          <p className="px-2 py-2 text-[13px] text-muted-foreground" role="status">Searching files…</p>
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
    </div>
  );

  return (
    <aside
      ref={asideRef}
      className="relative flex min-h-0 flex-col border-l border-border bg-sidebar"
    >
      {/* Left-edge resize handle (drag to widen/narrow the whole panel). */}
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
        <TabBtn id="search" label="Search files" />
        <TabBtn id="changes" label="Changes" />
        <TabBtn id="conversations" label="Conversations" />
      </header>

      {/* Saved conversations own their own scroller so a long history can be
          windowed without measuring a shared container. */}
      {tab === 'conversations' ? (
        <ConversationsPane
          threadId={thread?.id ?? null}
          activeConversationId={activeConversationId ?? null}
          refreshToken={conversationsVersion}
          onOpenConversation={onOpenConversation}
          onNewConversation={onNewConversation}
        />
      ) : (
        /* Lazy file tree: only the root is fetched on thread selection; each
           folder reads one additional level when expanded. */
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {tab === 'search' ? (
          renderSearchPane()
        ) : tab === 'changes' ? (
          changesLoading && visibleChanges.length === 0 ? (
            <p className="px-2 py-2 text-[13px] text-muted-foreground" role="status">Loading changes…</p>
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
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
                  aria-expanded={!sectionCollapsed}
                >
                  <span className="flex w-3 shrink-0 justify-center">
                    <Icon icon={sectionCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
                  </span>
                  <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                  <span className="truncate">{rootLabel}</span>
                </button>
                <button
                  type="button"
                  aria-label="Refresh working tree"
                  title="Refresh working tree"
                  onClick={() => gitRefreshRef.current?.refresh()}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground"
                >
                  <span className={changesLoading ? 'animate-spin' : undefined}>
                    <Icon icon={RefreshGlyph} size="xsm" color="inherit" />
                  </span>
                </button>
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
                        <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                        <span className="min-w-0 truncate">{nearestFolderName(folder)}</span>
                      </button>
                    )}
                    {!folderCollapsed && entries.map((change) => {
                      const visibleStatus = visibleGitStatus(change.status);
                      return (
                        <button
                          type="button"
                          key={`${change.source}:${change.path}`}
                          onClick={() => openVisibleChange(change)}
                          className="group/change flex w-full items-center gap-2 rounded-sm py-1.5 pr-2 text-left text-[13px] text-foreground hover:bg-muted"
                          style={{ paddingLeft: folder === '.' ? 31 : 51 }}
                        >
                          <span className="min-w-0 flex-1 truncate">{change.title}</span>
                          <span className={`shrink-0 font-medium ${visibleStatus.className}`}>{visibleStatus.label}</span>
                        </button>
                      );
                    })}
                  </section>
                );
              })}
            </div>
          )
        ) : (
          <div className="flex flex-col">
            <button
              type="button"
              title={rootPath ?? rootLabel}
              onClick={toggleSection}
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
                <p className="px-2 py-2 text-[13px] text-muted-foreground" role="status">Loading files…</p>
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
      )}

      {/* Bottom terminal strip — collapsible via the chevron; the content
          height is drag-resizable while expanded, with multiple instances. */}
      <div className="relative flex shrink-0 flex-col border-t border-border">
        {!terminalCollapsed && (
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize terminal panel"
            onPointerDown={startBottomDrag}
            className="absolute -top-[3px] left-0 z-20 h-1.5 w-full cursor-row-resize after:absolute after:content-[''] after:inset-x-0 after:top-1/2 after:h-[3px] after:-translate-y-1/2 after:bg-transparent after:transition-colors hover:after:bg-text-primary/30"
          />
        )}
        <div className="flex items-center gap-2 px-3 py-2">
          <button
            type="button"
            onClick={() => setTerminalCollapsed((v) => !v)}
            aria-label={terminalCollapsed ? 'Expand terminal' : 'Collapse terminal'}
            aria-expanded={!terminalCollapsed}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
          >
            <span className={'flex transition-transform duration-(--duration-fast) ' + (terminalCollapsed ? 'rotate-180' : '')}>
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-4 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {terminals.map((terminal) => (
              <div
                key={terminal.id}
                className={
                  'group/term relative flex shrink-0 items-center whitespace-nowrap rounded-sm py-1 text-[12.5px] transition-colors duration-(--duration-fast) ' +
                  (activeTerminal === terminal.id ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')
                }
              >
                <button
                  type="button"
                  onClick={() => { setActiveTerminal(terminal.id); setTerminalCollapsed(false); }}
                  className="whitespace-nowrap px-1 outline-none"
                >
                  Terminal {terminal.title}
                </button>
                {/* Close overlays the label's tail on hover instead of taking
                    its own slot at the end of the row. Hidden when it is the
                    last terminal, since at least one must remain open. */}
                {terminals.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Kill Terminal ${terminal.title}`}
                    title="Kill terminal"
                    onClick={() => killTerminal(terminal.id)}
                    className="absolute right-0 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded bg-sidebar text-muted-foreground opacity-0 outline-none transition-[opacity,color] duration-(--duration-fast) hover:text-foreground group-hover/term:opacity-100 focus-visible:opacity-100"
                  >
                    <Icon icon={EndGlyph} size="xsm" color="inherit" />
                  </button>
                )}
                {activeTerminal === terminal.id && (
                  <span className="absolute -bottom-1.5 left-1 right-1 h-0.5 rounded-full bg-act" />
                )}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={addTerminal}
            aria-label="New terminal"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
          >
            <Icon icon={NewGlyph} size="xsm" color="inherit" />
          </button>
        </div>
        {/*
          Only one visible surface owns a terminal session at a time. When a
          session is expanded into the center editor, the right panel shows a
          quiet placeholder instead of a second live terminal mirror.
        */}
        <div
          className="relative overflow-hidden transition-[height] duration-(--duration-medium) ease-emphasized"
          style={{ height: terminalCollapsed ? 0 : bottomH }}
        >
          {terminals.map((terminal) => {
            const cwd = thread?.worktreePath ?? repository?.path ?? '';
            const isActive = terminal.id === activeTerminal;
            const isExpanded = expandedTerminalIds.has(terminal.id);
            return (
              <div
                key={terminal.id}
                className="absolute inset-0"
                style={{
                  visibility: isActive ? 'visible' : 'hidden',
                  pointerEvents: isActive ? 'auto' : 'none',
                }}
              >
                {isExpanded ? (
                  <div className="flex h-full items-center justify-center px-4 text-center text-[12.5px] text-muted-foreground">
                    <div className="rounded-sm border border-border bg-sidebar/70 px-3 py-2">
                      <div className="font-medium text-foreground">Open in center</div>
                      <div className="mt-0.5">Close the center tab to dock it back here.</div>
                    </div>
                  </div>
                ) : thread ? (
                  <TerminalPane key={`${thread.id}:${terminal.id}`} sessionId={terminal.id} threadId={thread.id} active={isActive && !terminalCollapsed} />
                ) : null}
              </div>
            );
          })}
          {/* Expand the active terminal into a center panel. */}
          <button
            type="button"
            aria-label="Expand active terminal"
            title="Open in center"
            onClick={() => {
              const cwd = thread?.worktreePath ?? repository?.path ?? '';
              if (thread) onExpandTerminal(activeTerminal, worktreeName(cwd), thread.id, cwd);
            }}
            className="absolute bottom-2 right-2 z-10 flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-sidebar/90 text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:text-foreground"
          >
            <Icon icon={ExpandComposerGlyph} size="xsm" color="inherit" />
          </button>
        </div>
      </div>
    </aside>
  );
}
