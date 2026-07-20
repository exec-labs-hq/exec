/**
 * RightPanel — the IDE's right column: a file tree (All files / Changes) on top
 * and a Setup/Run/Terminal strip on the bottom, mirroring the reference IDE.
 * Why: the redesign's editor is an IDE, and an IDE shows the repo's files and a
 * terminal beside the work. Files/terminal are shell scaffolding for now (sample
 * under the design harness, honest-empty in the real app until a repo data model
 * lands — Technical PRD non-goal).
 * How it fits: HubApp passes the file list + the active repo label; the terminal
 * echoes the active branch. Presentational only.
 */
import { useCallback, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { FileGlyph, FolderGlyph, PanelToggleGlyph, SearchRowGlyph } from '../shared/icons.js';
import type { FileNode, Repository } from './workspace-model.js';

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

export interface RightPanelProps {
  files: FileNode[];
  repo: Repository | null;
  activeFilePath?: string;
  /** Open one file in the center workspace; folders remain tree-only rows. */
  onOpenFile: (file: FileNode) => void;
  /** Called with a new panel width (px) while the left-edge handle is dragged. */
  onResizeWidth: (width: number) => void;
}

export function RightPanel({
  files,
  repo,
  activeFilePath,
  onOpenFile,
  onResizeWidth,
}: RightPanelProps): React.JSX.Element {
  const [tab, setTab] = useState<'all' | 'changes'>('all');
  const [bottom, setBottom] = useState<'setup' | 'run' | 'terminal'>('terminal');
  /** Bottom (Setup/Run/Terminal) panel height in px, drag-resizable. */
  const [bottomH, setBottomH] = useState(160);
  const asideRef = useRef<HTMLElement>(null);

  // Drag the LEFT edge to resize the whole panel: width grows as the pointer
  // moves left (panel is anchored to the window's right edge). Listeners live
  // on window so the drag survives the pointer leaving the 6px handle.
  const startWidthDrag = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      const onMove = (ev: PointerEvent) => {
        onResizeWidth(Math.min(640, Math.max(260, window.innerWidth - ev.clientX)));
      };
      const stop = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', stop);
        document.body.style.cursor = '';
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
      setBottomH(Math.min(rect.height - 140, Math.max(96, rect.bottom - ev.clientY)));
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
  const folders = files.filter((f) => f.kind === 'folder');
  const flat = files.filter((f) => f.kind === 'file');
  const branch = repo?.branch ?? 'main';

  const TabBtn = ({ id, label }: { id: 'all' | 'changes'; label: string }): React.JSX.Element => (
    <button
      onClick={() => setTab(id)}
      className={
        'rounded-md px-2.5 py-1 text-[12.5px] transition-colors duration-(--duration-fast) ' +
        (tab === id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')
      }
    >
      {label}
    </button>
  );

  const BottomTab = ({ id, label }: { id: 'setup' | 'run' | 'terminal'; label: string }): React.JSX.Element => (
    <button
      onClick={() => setBottom(id)}
      className={
        'px-1 py-0.5 text-[12.5px] transition-colors duration-(--duration-fast) ' +
        (bottom === id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')
      }
    >
      {label}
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
        <div className="ml-auto flex items-center gap-1 text-muted-foreground">
          <button className="rounded-md p-1 transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground" aria-label="Tree">
            <Icon icon={PanelToggleGlyph} size="xsm" color="inherit" />
          </button>
          <button className="rounded-md p-1 transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground" aria-label="Search files">
            <Icon icon={SearchRowGlyph} size="xsm" color="inherit" />
          </button>
        </div>
      </header>

      {/* File tree */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {files.length === 0 ? (
          <p className="px-2 py-2 text-[13px] text-muted-foreground">
            {tab === 'all' ? 'Files appear here once a repo is connected.' : 'No changes yet.'}
          </p>
        ) : (
          <>
            {folders.map((f) => (
              <div
                key={f.name}
                className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-[5px] text-[13px] text-foreground hover:bg-muted"
              >
                <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                {f.name}
              </div>
            ))}
            {flat.map((f) => (
              <button
                type="button"
                key={f.path}
                onClick={() => onOpenFile(f)}
                className={
                  'flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-[5px] text-left text-[13px] text-foreground ' +
                  (activeFilePath === f.path
                    ? 'bg-accent'
                    : 'hover:bg-muted')
                }
              >
                <span className="flex w-4 justify-center">
                  <FileBadge badge={f.badge} />
                </span>
                {f.name}
              </button>
            ))}
          </>
        )}
      </div>

      {/* Bottom: Setup / Run / Terminal — height drag-resizable via the top edge. */}
      <div
        className="relative flex shrink-0 flex-col border-t border-border"
        style={{ height: bottomH }}
      >
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize terminal panel"
          onPointerDown={startBottomDrag}
          className="absolute -top-[3px] left-0 z-20 h-1.5 w-full cursor-row-resize after:absolute after:content-[''] after:inset-x-0 after:top-1/2 after:h-[3px] after:-translate-y-1/2 after:bg-transparent after:transition-colors hover:after:bg-text-primary/30"
        />
        <div className="flex items-center gap-4 px-3 py-2">
          <BottomTab id="setup" label="Setup" />
          <BottomTab id="run" label="Run" />
          <BottomTab id="terminal" label="Terminal" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 font-mono text-[12px] leading-relaxed">
          {bottom === 'terminal' ? (
            <div className="text-foreground">
              <span className="text-success">→</span>{' '}
              <span className="text-agent">{repo?.name ?? 'workspace'}</span>{' '}
              <span className="text-muted-foreground">git:(</span>
              <span className="text-act">{branch}</span>
              <span className="text-muted-foreground">)</span>{' '}
              <span className="inline-block h-3.5 w-1.5 translate-y-0.5 bg-text-primary/70" />
            </div>
          ) : (
            <div className="text-muted-foreground">{bottom === 'setup' ? 'No setup script configured.' : 'Nothing to run yet.'}</div>
          )}
        </div>
      </div>
    </aside>
  );
}
