import type { MouseEventHandler } from 'react';

import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import {
  BackGlyph,
  ForwardGlyph,
  PanelToggleGlyph,
  SidebarToggleGlyph,
} from '../../../components/icons/index.js';

export interface ConsoleTitleBarProps {
  isFullscreen: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  title: string | null;
  showFilesPanelToggle: boolean;
  filesPanelOpen: boolean;
  /** Names the right toggle for what it opens on this page. */
  filesPanelLabel?: string;
  onToggleFilesPanel: () => void;
  onMouseDown: MouseEventHandler<HTMLElement>;
  onDoubleClick: MouseEventHandler<HTMLElement>;
}

/** Console chrome only. Route, history, and all action state stay with the root. */
export function ConsoleTitleBar({
  isFullscreen,
  sidebarOpen,
  onToggleSidebar,
  canBack,
  canForward,
  onBack,
  onForward,
  title,
  showFilesPanelToggle,
  filesPanelOpen,
  filesPanelLabel = 'Toggle files panel',
  onToggleFilesPanel,
  onMouseDown,
  onDoubleClick,
}: ConsoleTitleBarProps): React.JSX.Element {
  const sidebarToggle = (
    <div className={`win-nav-sidebar-toggle flex items-center${sidebarOpen ? ' ml-1' : ''}`}>
      <Tooltip content={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'} hasHoverIndication={false}>
        <button
          type="button"
          className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
          aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          onClick={onToggleSidebar}
        >
          <Icon icon={SidebarToggleGlyph} size="sm" color="inherit" />
        </button>
      </Tooltip>
    </div>
  );

  return (
    /* First chrome row. On macOS the native traffic lights are overlaid on
       the webview and own their own hit area, so the left controls start
       clear of them instead of fighting for the same pixels. While workspace
       tabs own the top row (#root[data-titlebar='compact']), console.css
       narrows this header to the sidebar column and pins the sidebar toggle
       to its right edge; over a collapsed sidebar the toggle renders ahead of
       Back and Forward so DOM/Tab order matches visual order. */
    <header
      className={
        'win-nav fixed inset-x-0 top-0 z-[80] flex h-9 items-center bg-sidebar/95 pr-2 backdrop-blur-xl select-none ' +
        (isFullscreen ? 'pl-2' : 'pl-[80px]')
      }
      onMouseDown={onMouseDown}
      onDoubleClick={onDoubleClick}
    >
      {!sidebarOpen && sidebarToggle}
      <div className="flex items-center gap-1">
        <Tooltip content="Back" hasHoverIndication={false}>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
            aria-label="Back"
            disabled={!canBack}
            onClick={onBack}
          >
            <Icon icon={BackGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
        <Tooltip content="Forward" hasHoverIndication={false}>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground disabled:opacity-25 disabled:hover:bg-transparent"
            aria-label="Forward"
            disabled={!canForward}
            onClick={onForward}
          >
            <Icon icon={ForwardGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
      </div>
      {sidebarOpen && sidebarToggle}

      {title && (
        <div className="win-nav-title pointer-events-none absolute left-1/2 z-10 max-w-[44vw] -translate-x-1/2 truncate text-center text-[12px] font-medium text-muted-foreground">
          {title}
        </div>
      )}

      {/* Only rendered when it has content: an empty ml-auto sibling would split the free space with the sidebar toggle. */}
      {showFilesPanelToggle && (
        <div className="ml-auto flex items-center gap-1">
          <Tooltip content={filesPanelLabel} hasHoverIndication={false}>
            <button
              type="button"
              className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ${filesPanelOpen ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
              aria-label={filesPanelLabel}
              aria-pressed={filesPanelOpen}
              onClick={onToggleFilesPanel}
            >
              <Icon icon={PanelToggleGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        </div>
      )}
    </header>
  );
}
