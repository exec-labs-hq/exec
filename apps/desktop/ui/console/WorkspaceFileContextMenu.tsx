import {
  AddRepositoryGlyph,
  CopyGlyph,
  EditGlyph,
  ForgetGlyph,
  OpenRefGlyph,
  PanelToggleGlyph,
  ScaffoldGlyph,
  SidebarToggleGlyph,
  ToolGlyph,
} from '../shared/icons.js';
import type { FileNode } from './workspace-model.js';
import { WorkspaceMenuDivider, WorkspaceMenuRow, WorkspacePopoverMenu } from './WorkspacePopoverMenu.js';

const MENU_WIDTH = 256;

export type WorkspaceFileAction =
  | 'open-split-right'
  | 'open-split-left'
  | 'new-file'
  | 'new-folder'
  | 'copy'
  | 'copy-path'
  | 'copy-relative-path'
  | 'open-terminal'
  | 'reveal'
  | 'rename'
  | 'delete';

export interface WorkspaceFileMenuTarget extends FileNode {
  x: number;
  y: number;
  /** The workspace itself supports only actions that do not mutate its identity. */
  isRoot?: boolean;
}

export function WorkspaceFileContextMenu({
  target,
  trigger,
  onAction,
  onDismiss,
}: {
  target: WorkspaceFileMenuTarget | null;
  trigger: () => HTMLElement | null;
  onAction: (action: WorkspaceFileAction, target: WorkspaceFileMenuTarget) => void;
  onDismiss: () => void;
}): React.JSX.Element | null {
  if (!target) return null;
  const invoke = (action: WorkspaceFileAction): void => {
    onAction(action, target);
    onDismiss();
  };

  return (
    <WorkspacePopoverMenu
      target={target}
      width={MENU_WIDTH}
      ariaLabel={`Actions for ${target.name}`}
      trigger={trigger}
      onDismiss={onDismiss}
    >
      {target.kind === 'file' && <>
        <WorkspaceMenuRow
          label="Open in Split Right"
          icon={PanelToggleGlyph}
          onClick={() => invoke('open-split-right')}
        />
        <WorkspaceMenuRow
          label="Open in Split Left"
          icon={SidebarToggleGlyph}
          onClick={() => invoke('open-split-left')}
        />
        <WorkspaceMenuDivider />
      </>}
      <WorkspaceMenuRow label="New File" icon={ScaffoldGlyph} onClick={() => invoke('new-file')} />
      <WorkspaceMenuRow label="New Folder" icon={AddRepositoryGlyph} onClick={() => invoke('new-folder')} />
      <WorkspaceMenuDivider />
      {!target.isRoot && <WorkspaceMenuRow label="Copy" icon={CopyGlyph} onClick={() => invoke('copy')} />}
      <WorkspaceMenuRow label="Copy Path" icon={CopyGlyph} onClick={() => invoke('copy-path')} />
      <WorkspaceMenuRow label="Copy Relative Path" icon={CopyGlyph} onClick={() => invoke('copy-relative-path')} />
      <WorkspaceMenuDivider />
      <WorkspaceMenuRow label="Open in Terminal" icon={ToolGlyph} onClick={() => invoke('open-terminal')} />
      {!target.isRoot && <WorkspaceMenuRow label="Reveal in Finder" icon={OpenRefGlyph} onClick={() => invoke('reveal')} />}
      {!target.isRoot && <>
        <WorkspaceMenuDivider />
        <WorkspaceMenuRow label="Rename" icon={EditGlyph} onClick={() => invoke('rename')} />
        <WorkspaceMenuDivider />
        <WorkspaceMenuRow label="Delete" icon={ForgetGlyph} destructive onClick={() => invoke('delete')} />
      </>}
    </WorkspacePopoverMenu>
  );
}
