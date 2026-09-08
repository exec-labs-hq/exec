/**
 * The strip above a document.
 *
 * It stays the same height and the same shape in every state, including while a
 * document is failing to open. A bar that appears when a document loads makes
 * the whole pane jump at the moment a person's eyes are already moving to the
 * content, so the bar is constant and only its contents change.
 *
 * Controls drop out as the pane narrows rather than wrapping or shrinking, in a
 * fixed order: the rarest thing to need goes first. Secondary actions live in
 * the overflow, which is what lets the message below keep exactly one action.
 */
import { useCallback, useRef, useState } from 'react';
import { ExternalLink, MoreHorizontal, PanelLeft, Search } from 'lucide-react';
import { FolderGlyph, LinkGlyph } from '../../../shared/icons.js';
import { WorkspaceMenuRow, WorkspacePopoverMenu } from '../../WorkspacePopoverMenu.js';
import { stepZoom, zoomLabel, type ZoomMode } from './zoom.js';

const MENU_WIDTH = 224;

/**
 * Pane widths at which controls drop out.
 *
 * A split pane is exactly where these controls are most cramped and least
 * needed, so they leave in order of how rarely they are wanted.
 */
const SHOW_THUMBNAIL_TOGGLE = 900;
const SHOW_ZOOM = 640;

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
}: {
  name: string;
  /** Shown once known. Absent rather than zero while a document is opening. */
  pageCount: number | null;
  /** `null` for surfaces with nothing to zoom, which hides the control. */
  zoomMode: ZoomMode | null;
  resolvedScale: number;
  onZoomModeChange: (mode: ZoomMode) => void;
  paneWidth: number;
  thumbnailsOpen: boolean;
  onToggleThumbnails: (() => void) | null;
  onOpenFind: (() => void) | null;
  onOpenExternally: () => void;
  onShowInFolder: () => void;
}): React.JSX.Element {
  // The menu anchors to the button that opened it, and must keep anchoring
  // there while the pane resizes, so the element is held rather than measured
  // once at open time.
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
        <ChromeButton
          label={thumbnailsOpen ? 'Hide pages' : 'Show pages'}
          pressed={thumbnailsOpen}
          onClick={onToggleThumbnails}
        >
          <PanelLeft size={14} strokeWidth={1.5} aria-hidden />
        </ChromeButton>
      ) : null}

      <span className="min-w-0 flex-1 truncate type-caption text-foreground" title={name}>
        {name}
      </span>

      {pageCount !== null ? (
        <span className="shrink-0 type-caption text-muted-foreground">
          {pageCount === 1 ? '1 page' : `${pageCount} pages`}
        </span>
      ) : null}

      {showZoom && zoomMode ? (
        <div className="flex shrink-0 items-center gap-0.5">
          <ChromeButton
            label="Zoom out"
            onClick={() => onZoomModeChange({ kind: 'fixed', scale: stepZoom(resolvedScale, -1) })}
          >
            &minus;
          </ChromeButton>
          <span className="min-w-16 text-center type-caption tabular-nums text-muted-foreground">
            {zoomLabel(zoomMode, resolvedScale)}
          </span>
          <ChromeButton
            label="Zoom in"
            onClick={() => onZoomModeChange({ kind: 'fixed', scale: stepZoom(resolvedScale, 1) })}
          >
            +
          </ChromeButton>
        </div>
      ) : null}

      {onOpenFind ? (
        <ChromeButton label="Find" onClick={onOpenFind}>
          <Search size={14} strokeWidth={1.5} aria-hidden />
        </ChromeButton>
      ) : null}

      <ChromeButton label="Open in default app" onClick={onOpenExternally}>
        <ExternalLink size={14} strokeWidth={1.5} aria-hidden />
      </ChromeButton>

      <ChromeButton ref={overflowRef} label="More actions" onClick={openMenu}>
        <MoreHorizontal size={14} strokeWidth={1.5} aria-hidden />
      </ChromeButton>

      <WorkspacePopoverMenu
        target={menuTarget}
        width={MENU_WIDTH}
        ariaLabel={`Actions for ${name}`}
        trigger={triggerElement}
        onDismiss={() => setMenuTarget(null)}
      >
        {/*
          The fit modes live here rather than in the strip. They are chosen once
          and then left alone, unlike the stepper which is pressed repeatedly, so
          spending permanent width on them would be the wrong trade. When the
          pane is too narrow for the stepper, this is also where zoom survives.
        */}
        {zoomMode ? (
          <>
            <WorkspaceMenuRow
              label="Fit Width"
              icon={FolderGlyph}
              onClick={() => { setMenuTarget(null); onZoomModeChange({ kind: 'fitWidth' }); }}
            />
            <WorkspaceMenuRow
              label="Fit Page"
              icon={FolderGlyph}
              onClick={() => { setMenuTarget(null); onZoomModeChange({ kind: 'fitPage' }); }}
            />
            <WorkspaceMenuRow
              label="Actual Size"
              icon={FolderGlyph}
              onClick={() => { setMenuTarget(null); onZoomModeChange({ kind: 'fixed', scale: 1 }); }}
            />
          </>
        ) : null}
        <WorkspaceMenuRow
          label="Show in Folder"
          icon={FolderGlyph}
          onClick={() => { setMenuTarget(null); onShowInFolder(); }}
        />
        <WorkspaceMenuRow
          label="Open in Default App"
          icon={LinkGlyph}
          onClick={() => { setMenuTarget(null); onOpenExternally(); }}
        />
      </WorkspacePopoverMenu>
    </div>
  );
}

const ChromeButton = ({
  ref,
  label,
  onClick,
  pressed,
  children,
}: {
  ref?: React.Ref<HTMLButtonElement>;
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: React.ReactNode;
}): React.JSX.Element => {
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      className={
        'grid size-6 shrink-0 place-items-center rounded-compact-control type-caption transition-colors ' +
        'hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring ' +
        (pressed ? 'bg-muted text-foreground' : 'text-muted-foreground')
      }
    >
      {children}
    </button>
  );
};
