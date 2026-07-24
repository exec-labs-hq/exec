/**
 * The IDE's right column: lazy worktree files, Git changes/review, and the
 * Setup/Run/Terminal strip. Native data comes from scoped Rust filesystem and
 * Git commands; only the browser design harness uses fixtures.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, EndGlyph, ExpandComposerGlyph, FileGlyph, FolderGlyph, NewGlyph, SearchRowGlyph } from '../shared/icons.js';
import { getGitReviewStatus, getGitStatus, readDirectory } from '../shared/ipc.js';
import { fileIconName, folderIconName, iconUrl, loadIconManifest, type IconManifest } from './material-icons.js';
import type { ChangeEntry, FileNode, Project, Thread } from './workspace-model.js';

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

function updateNode(nodes: TreeNode[], path: string, update: (node: TreeNode) => TreeNode): TreeNode[] {
  return nodes.map((node) =>
    node.path === path
      ? update(node)
      : node.children
        ? { ...node, children: updateNode(node.children, path, update) }
        : node,
  );
}

export interface RightPanelProps {
  rootPath: string | null;
  project: Project | null;
  thread: Thread | null;
  changesVersion: number;
  activeFilePath?: string;
  /** Open one file in the center workspace; folders remain tree-only rows. */
  onOpenFile: (file: FileNode) => void;
  onOpenChange: (change: ChangeEntry) => void;
  onOpenReview: (change: ChangeEntry) => void;
  /** Called with a new panel width (px) while the left-edge handle is dragged. */
  onResizeWidth: (width: number) => void;
  /** Open a terminal instance as an untitled center panel. */
  onExpandTerminal: (terminalId: number) => void;
}

export function RightPanel({
  rootPath,
  project,
  thread,
  changesVersion,
  activeFilePath,
  onOpenFile,
  onOpenChange,
  onOpenReview,
  onResizeWidth,
  onExpandTerminal,
}: RightPanelProps): React.JSX.Element {
  const [tab, setTab] = useState<'all' | 'changes' | 'review'>('all');
  // File-search panel state (VS Code / Cursor style filter over the tree).
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [includeGlobs, setIncludeGlobs] = useState('');
  const [excludeGlobs, setExcludeGlobs] = useState('');
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [icons, setIcons] = useState<IconManifest | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [changes, setChanges] = useState<ChangeEntry[]>([]);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  /** Terminal instances (ids), the active one, and whether the strip is open. */
  const [terminals, setTerminals] = useState<number[]>([1]);
  const [activeTerminal, setActiveTerminal] = useState(1);
  const [terminalCollapsed, setTerminalCollapsed] = useState(false);
  /** Terminal content height in px, drag-resizable while expanded. */
  const [bottomH, setBottomH] = useState(280);
  const asideRef = useRef<HTMLElement>(null);

  // Material Icon Theme manifest — lazy-loaded once; rows fall back to the
  // neutral lucide glyphs until it resolves.
  useEffect(() => {
    let active = true;
    void loadIconManifest().then((manifest) => { if (active) setIcons(manifest); });
    return () => { active = false; };
  }, []);

  const addTerminal = (): void => {
    setTerminals((ids) => {
      const next = (ids.at(-1) ?? 0) + 1;
      setActiveTerminal(next);
      return [...ids, next];
    });
    setTerminalCollapsed(false);
  };

  const killTerminal = (id: number): void => {
    setTerminals((ids) => {
      // Always keep at least one terminal open.
      if (ids.length <= 1) return ids;
      const remaining = ids.filter((value) => value !== id);
      setActiveTerminal((current) => (current === id ? remaining.at(-1) ?? current : current));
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
        if (active) setTreeError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (active) setTreeLoading(false);
      });
    return () => { active = false; };
  }, [rootPath]);

  useEffect(() => {
    let active = true;
    setChanges([]);
    setChangesError(null);
    if (!rootPath) return () => { active = false; };
    setChangesLoading(true);
    const request = tab === 'review' && project
      ? getGitReviewStatus(rootPath, project.baseBranch)
      : getGitStatus(rootPath);
    void request
      .then((result) => { if (active) setChanges(result); })
      .catch((error: unknown) => {
        if (active) setChangesError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => { if (active) setChangesLoading(false); });
    return () => { active = false; };
  }, [changesVersion, project, rootPath, tab]);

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
      setTreeError(error instanceof Error ? error.message : String(error));
      setTree((nodes) => updateNode(nodes, folder.path, (node) => ({ ...node, loading: false })));
    }
  };

  const branch = thread?.branch ?? project?.baseBranch ?? 'main';

  // Build a name matcher from the query + toggles. Invalid regex matches
  // nothing (VS Code shows an error state; here we simply show no results).
  const nameMatcher = ((): ((name: string) => boolean) | null => {
    if (!query.trim()) return null;
    try {
      let pattern = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (wholeWord) pattern = `\\b${pattern}\\b`;
      const re = new RegExp(pattern, matchCase ? '' : 'i');
      return (name) => re.test(name);
    } catch {
      return () => false;
    }
  })();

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

  // When a search is active, keep only matching files (and the folders that
  // contain them, auto-expanded). Empty query → the full tree.
  const filterTree = (nodes: TreeNode[]): TreeNode[] =>
    nodes.flatMap((node) => {
      if (node.kind === 'folder') {
        const children = filterTree(node.children ?? []);
        return children.length ? [{ ...node, children, expanded: true }] : [];
      }
      return nameMatcher!(node.name) && pathAllowed(node.path) ? [node] : [];
    });
  const visibleTree = nameMatcher ? filterTree(tree) : tree;

  const renderNodes = (nodes: TreeNode[], depth = 0): React.JSX.Element[] =>
    nodes.flatMap((node) => {
      const row = node.kind === 'folder' ? (
        <button
          type="button"
          key={node.path}
          onClick={() => void toggleFolder(node)}
          className="flex w-full items-center gap-2 rounded-md py-[5px] pr-2 text-left text-[13px] text-foreground hover:bg-muted"
          style={{ paddingLeft: 8 + depth * 14 }}
          aria-expanded={node.expanded}
        >
          <span className="w-3 text-[10px] text-muted-foreground">{node.loading ? '…' : node.expanded ? '⌄' : '›'}</span>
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
          className={'flex w-full items-center gap-2.5 rounded-md py-[5px] pr-2 text-left text-[13px] text-foreground ' +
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

  const changeGroups = changes.reduce<Record<string, ChangeEntry[]>>((groups, change) => {
    const slash = change.path.lastIndexOf('/');
    const folder = slash < 0 ? '.' : change.path.slice(0, slash);
    (groups[folder] ??= []).push(change);
    return groups;
  }, {});

  const TabBtn = ({ id, label }: { id: 'all' | 'changes' | 'review'; label: string }): React.JSX.Element => (
    <button
      onClick={() => setTab(id)}
      className={
        'rounded-md px-2.5 py-1 text-[12.5px] transition-colors duration-(--duration-fast) ' +
        (tab === id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')
      }
    >
      <span className="flex items-center gap-1.5">
        {label}
        {id !== 'all' && changes.length > 0 && <Badge label={changes.length} variant="neutral" />}
      </span>
    </button>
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
      {/* Files header */}
      <header className="flex items-center gap-1 px-3 py-2">
        <TabBtn id="all" label="All files" />
        <TabBtn id="changes" label="Changes" />
        <TabBtn id="review" label="Review" />
        <div className="ml-auto flex items-center gap-1 text-muted-foreground">
          <button
            className={
              'rounded-md p-1 transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ' +
              (searchOpen ? 'bg-muted text-foreground' : '')
            }
            aria-label="Search files"
            aria-pressed={searchOpen}
            onClick={() => setSearchOpen((v) => !v)}
          >
            <Icon icon={SearchRowGlyph} size="xsm" color="inherit" />
          </button>
        </div>
      </header>

      {/* File-search panel — expands between the header and the file list. */}
      {searchOpen && (
        <div className="flex flex-col gap-2 border-b border-border px-3 pb-3 pt-1">
          <div className="flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 focus-within:border-border-strong">
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              aria-label="Search files"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            <SearchToggle label="Aa" title="Match case" active={matchCase} onClick={() => setMatchCase((v) => !v)} />
            <SearchToggle label="ab" title="Match whole word" active={wholeWord} onClick={() => setWholeWord((v) => !v)} underline />
            <SearchToggle label=".*" title="Use regular expression" active={useRegex} onClick={() => setUseRegex((v) => !v)} />
            <button
              type="button"
              aria-label="Toggle search details"
              aria-expanded={showFilters}
              onClick={() => setShowFilters((v) => !v)}
              className={
                'flex h-5 min-w-[22px] items-center justify-center rounded px-1 text-[13px] leading-none transition-colors duration-(--duration-fast) ' +
                (showFilters ? 'bg-act/25 text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground')
              }
            >
              <span className="-translate-y-[3px] leading-none">…</span>
            </button>
          </div>
          {showFilters && (
            <div className="flex flex-col gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-muted-foreground">files to include</span>
                <input
                  value={includeGlobs}
                  onChange={(e) => setIncludeGlobs(e.target.value)}
                  placeholder="e.g. *.ts, src/**"
                  className="rounded-md border border-border bg-background px-2 py-1 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground focus:border-border-strong"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-muted-foreground">files to exclude</span>
                <input
                  value={excludeGlobs}
                  onChange={(e) => setExcludeGlobs(e.target.value)}
                  placeholder="e.g. *.test.ts, dist/**"
                  className="rounded-md border border-border bg-background px-2 py-1 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground focus:border-border-strong"
                />
              </label>
            </div>
          )}
        </div>
      )}

      {/* Lazy file tree: only the root is fetched on thread selection; each
          folder reads one additional level when expanded. */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {tab === 'changes' || tab === 'review' ? (
          changesLoading ? (
            <p className="px-2 py-2 text-[13px] text-muted-foreground" role="status">Loading changes…</p>
          ) : changesError ? (
            <p className="px-2 py-2 text-[13px] text-danger" role="alert">{changesError}</p>
          ) : changes.length === 0 ? (
            <div className="grid min-h-40 place-items-center text-center text-[13px] text-muted-foreground">
              <span><span className="mb-2 block text-success">✓</span>{tab === 'review' ? 'No thread changes against the base branch.' : 'No changes in this worktree.'}</span>
            </div>
          ) : (
            <div className="flex flex-col">
              {Object.entries(changeGroups).map(([folder, entries]) => (
                <section key={folder}>
                  <h3 className="flex items-center gap-2 px-2 py-1.5 text-[12px] font-medium text-muted-foreground">
                    <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                    <span className="truncate">{folder === '.' ? project?.name ?? 'Project' : folder}</span>
                  </h3>
                  {entries.map((change) => {
                    const name = change.path.split('/').at(-1) ?? change.path;
                    return (
                      <button
                        type="button"
                        key={change.path}
                        onClick={() => tab === 'review' ? onOpenReview(change) : onOpenChange(change)}
                        className="flex w-full items-center gap-2 rounded-md py-1.5 pl-7 pr-2 text-left text-[12px] text-foreground hover:bg-muted"
                      >
                        <span className="min-w-0 flex-1 truncate">{name}</span>
                        <span className="text-muted-foreground">{change.status}</span>
                        <span className="text-success">+{change.additions}</span>
                        <span className="text-danger">-{change.deletions}</span>
                      </button>
                    );
                  })}
                </section>
              ))}
            </div>
          )
        ) : treeLoading ? (
          <p className="px-2 py-2 text-[13px] text-muted-foreground" role="status">Loading files…</p>
        ) : treeError ? (
          <p className="px-2 py-2 text-[13px] text-danger" role="alert">{treeError}</p>
        ) : tree.length === 0 ? (
          <p className="px-2 py-2 text-[13px] text-muted-foreground">
            {rootPath ? 'This worktree is empty.' : 'Files appear here once a project is connected.'}
          </p>
        ) : nameMatcher && visibleTree.length === 0 ? (
          <p className="px-2 py-2 text-[13px] text-muted-foreground">No files match your search.</p>
        ) : renderNodes(visibleTree)}
      </div>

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
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
          >
            <span className={'flex transition-transform duration-(--duration-fast) ' + (terminalCollapsed ? 'rotate-180' : '')}>
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-4 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {terminals.map((id) => (
              <div
                key={id}
                className={
                  'group/term relative flex shrink-0 items-center whitespace-nowrap rounded-md py-1 text-[12.5px] transition-colors duration-(--duration-fast) ' +
                  (activeTerminal === id ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')
                }
              >
                <button
                  type="button"
                  onClick={() => { setActiveTerminal(id); setTerminalCollapsed(false); }}
                  className="whitespace-nowrap px-1 outline-none"
                >
                  Terminal {id}
                </button>
                {/* Close overlays the label's tail on hover instead of taking
                    its own slot at the end of the row. Hidden when it is the
                    last terminal, since at least one must remain open. */}
                {terminals.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Kill Terminal ${id}`}
                    title="Kill terminal"
                    onClick={() => killTerminal(id)}
                    className="absolute right-0 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded bg-sidebar text-muted-foreground opacity-0 outline-none transition-[opacity,color] duration-(--duration-fast) hover:text-foreground group-hover/term:opacity-100 focus-visible:opacity-100"
                  >
                    <Icon icon={EndGlyph} size="xsm" color="inherit" />
                  </button>
                )}
                {activeTerminal === id && (
                  <span className="absolute -bottom-1.5 left-1 right-1 h-0.5 rounded-full bg-act" />
                )}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={addTerminal}
            aria-label="New terminal"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
          >
            <Icon icon={NewGlyph} size="xsm" color="inherit" />
          </button>
        </div>
        <div
          className="relative overflow-hidden transition-[height] duration-(--duration-medium) ease-emphasized"
          style={{ height: terminalCollapsed ? 0 : bottomH }}
        >
          <div className="h-full overflow-y-auto px-3 pb-3 font-mono text-[12px] leading-relaxed">
            <div className="text-foreground">
              <span className="text-success">→</span>{' '}
              <span className="text-agent">{project?.name ?? 'workspace'}</span>{' '}
              <span className="text-muted-foreground">git:(</span>
              <span className="text-act">{branch}</span>
              <span className="text-muted-foreground">)</span>{' '}
              <span className="inline-block h-3.5 w-1.5 translate-y-0.5 bg-text-primary/70" />
            </div>
          </div>
          {/* Expand the active terminal into a center panel. */}
          <button
            type="button"
            aria-label={`Expand Terminal ${activeTerminal}`}
            title="Open in center"
            onClick={() => onExpandTerminal(activeTerminal)}
            className="absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-md border border-border bg-sidebar/90 text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:text-foreground"
          >
            <Icon icon={ExpandComposerGlyph} size="xsm" color="inherit" />
          </button>
        </div>
      </div>
    </aside>
  );
}
