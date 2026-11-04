import { useCallback, useRef, useState } from 'react';
import { ExternalLink, MoreHorizontal, PanelLeft, Search } from 'lucide-react';

import type { PdfZoomMode } from '../../pdf/model/contracts.js';
import { stepZoom, zoomLabel } from '../../pdf/model/zoom.js';
import { DocumentChromeButton } from './DocumentChromeButton.js';
import { DocumentChromeMenu } from './DocumentChromeMenu.js';

const SHOW_THUMBNAIL_TOGGLE = 900;
const SHOW_ZOOM = 640;

export interface DocumentChromeProps {
  name: string;
  pageCount: number | null;
  zoomMode: PdfZoomMode | null;
  resolvedScale: number;
  onZoomModeChange: (mode: PdfZoomMode) => void;
  paneWidth: number;
  thumbnailsOpen: boolean;
  onToggleThumbnails: (() => void) | null;
  onOpenFind: (() => void) | null;
  /** Both are absent for a file that has no path to hand to the system. */
  onOpenExternally: (() => void) | null;
  onShowInFolder: (() => void) | null;
}

/** Document controls that stay stable through loading, error, and ready states. */
export function DocumentChrome({
  name,
  pageCount,
  zoomMode,
  resolvedScale,
  onZoomModeChange,
  paneWidth,
  thumbnailsOpen,
  onToggleThumbnails,
  onOpenFind,
  onOpenExternally,
  onShowInFolder,
}: DocumentChromeProps): React.JSX.Element {
  const overflowRef = useRef<HTMLButtonElement>(null);
  const [menuTarget, setMenuTarget] = useState<{ x: number; y: number } | null>(null);
  const triggerElement = useCallback(() => overflowRef.current, []);
  const openMenu = (): void => {
    const bounds = overflowRef.current?.getBoundingClientRect();
    if (bounds) setMenuTarget({ x: bounds.right, y: bounds.bottom });
  };
  const showZoom = zoomMode !== null && paneWidth >= SHOW_ZOOM;
  const showThumbnailToggle = onToggleThumbnails !== null && paneWidth >= SHOW_THUMBNAIL_TOGGLE;

  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
      {showThumbnailToggle ? (
        <DocumentChromeButton
          label={thumbnailsOpen ? 'Hide pages' : 'Show pages'}
          pressed={thumbnailsOpen}
          onClick={onToggleThumbnails}
        >
          <PanelLeft size={14} strokeWidth={1.5} aria-hidden />
        </DocumentChromeButton>
      ) : null}
      <span className="min-w-0 flex-1 truncate type-caption text-foreground" title={name}>{name}</span>
      {pageCount !== null ? (
        <span className="shrink-0 type-caption text-muted-foreground">
          {pageCount === 1 ? '1 page' : `${pageCount} pages`}
        </span>
      ) : null}
      {showZoom && zoomMode ? (
        <div className="flex shrink-0 items-center gap-0.5">
          <DocumentChromeButton label="Zoom out" onClick={() => onZoomModeChange({ kind: 'fixed', scale: stepZoom(resolvedScale, -1) })}>&minus;</DocumentChromeButton>
          <span className="min-w-16 text-center type-caption tabular-nums text-muted-foreground">
            {zoomLabel(zoomMode, resolvedScale)}
          </span>
          <DocumentChromeButton label="Zoom in" onClick={() => onZoomModeChange({ kind: 'fixed', scale: stepZoom(resolvedScale, 1) })}>+</DocumentChromeButton>
        </div>
      ) : null}
      {onOpenFind ? <DocumentChromeButton label="Find" onClick={onOpenFind}><Search size={14} strokeWidth={1.5} aria-hidden /></DocumentChromeButton> : null}
      {onOpenExternally ? <DocumentChromeButton label="Open in default app" onClick={onOpenExternally}><ExternalLink size={14} strokeWidth={1.5} aria-hidden /></DocumentChromeButton> : null}
      <DocumentChromeButton ref={overflowRef} label="More actions" onClick={openMenu}><MoreHorizontal size={14} strokeWidth={1.5} aria-hidden /></DocumentChromeButton>
      <DocumentChromeMenu
        target={menuTarget}
        name={name}
        trigger={triggerElement}
        onDismiss={() => setMenuTarget(null)}
        zoomMode={zoomMode}
        onZoomModeChange={onZoomModeChange}
        onOpenExternally={onOpenExternally}
        onShowInFolder={onShowInFolder}
      />
    </div>
  );
}
