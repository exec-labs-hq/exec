import { FolderGlyph, LinkGlyph } from '../../../../../components/icons/index.js';
import { WorkspaceMenuRow, WorkspacePopoverMenu } from '../../../components/WorkspacePopoverMenu.js';
import type { PdfZoomMode } from '../../pdf/model/contracts.js';

const MENU_WIDTH = 224;

interface DocumentChromeMenuProps {
  target: { x: number; y: number } | null;
  name: string;
  trigger: () => HTMLButtonElement | null;
  onDismiss: () => void;
  zoomMode: PdfZoomMode | null;
  onZoomModeChange: (mode: PdfZoomMode) => void;
  onOpenExternally: (() => void) | null;
  onShowInFolder: (() => void) | null;
}

/** Overflow actions preserve document controls when a split pane is narrow. */
export function DocumentChromeMenu({
  target,
  name,
  trigger,
  onDismiss,
  zoomMode,
  onZoomModeChange,
  onOpenExternally,
  onShowInFolder,
}: DocumentChromeMenuProps): React.JSX.Element {
  return (
    <WorkspacePopoverMenu
      target={target}
      width={MENU_WIDTH}
      ariaLabel={`Actions for ${name}`}
      trigger={trigger}
      onDismiss={onDismiss}
    >
      {zoomMode ? (
        <>
          <WorkspaceMenuRow
            label="Fit Width"
            icon={FolderGlyph}
            onClick={() => { onDismiss(); onZoomModeChange({ kind: 'fitWidth' }); }}
          />
          <WorkspaceMenuRow
            label="Fit Page"
            icon={FolderGlyph}
            onClick={() => { onDismiss(); onZoomModeChange({ kind: 'fitPage' }); }}
          />
          <WorkspaceMenuRow
            label="Actual Size"
            icon={FolderGlyph}
            onClick={() => { onDismiss(); onZoomModeChange({ kind: 'fixed', scale: 1 }); }}
          />
        </>
      ) : null}
      {onShowInFolder ? (
        <WorkspaceMenuRow
          label="Show in Folder"
          icon={FolderGlyph}
          onClick={() => { onDismiss(); onShowInFolder(); }}
        />
      ) : null}
      {onOpenExternally ? (
        <WorkspaceMenuRow
          label="Open in Default App"
          icon={LinkGlyph}
          onClick={() => { onDismiss(); onOpenExternally(); }}
        />
      ) : null}
    </WorkspacePopoverMenu>
  );
}
