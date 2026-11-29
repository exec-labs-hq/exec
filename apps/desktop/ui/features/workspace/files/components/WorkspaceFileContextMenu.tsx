import { AddRepositoryGlyph, CopyGlyph, EditGlyph, ForgetGlyph, OpenRefGlyph, PanelToggleGlyph, ScaffoldGlyph, SidebarToggleGlyph, ToolGlyph } from '../../../../components/icons/index.js';
import { isRemoteQualifiedPath } from '../../../../entities/ssh-host/public.js';
import type { WorkspaceEntryAction, WorkspaceEntryMenuTarget } from '../model/workspace-entry-actions.js';
import { WorkspaceMenuDivider, WorkspaceMenuRow, WorkspacePopoverMenu } from '../../components/WorkspacePopoverMenu.js';

const MENU_WIDTH = 256;
export type { WorkspaceEntryAction as WorkspaceFileAction, WorkspaceEntryMenuTarget as WorkspaceFileMenuTarget } from '../model/workspace-entry-actions.js';

/** Context menu for file-tree and Git-change entries. Mutations remain in useWorkspaceEntryActions. */
export function WorkspaceFileContextMenu({ target, trigger, onAction, onDismiss }: {
  target: WorkspaceEntryMenuTarget | null;
  trigger: () => HTMLElement | null;
  onAction: (action: WorkspaceEntryAction, target: WorkspaceEntryMenuTarget) => void;
  onDismiss: () => void;
}): React.JSX.Element | null {
  if (!target) return null;
  const isRemote = isRemoteQualifiedPath(target.path);
  const invoke = (action: WorkspaceEntryAction): void => { onAction(action, target); onDismiss(); };
  return <WorkspacePopoverMenu target={target} width={MENU_WIDTH} ariaLabel={`Actions for ${target.title ?? target.name}`} trigger={trigger} onDismiss={onDismiss}>
    {target.kind === 'file' && <><WorkspaceMenuRow label="Open in Split Right" icon={PanelToggleGlyph} onClick={() => invoke('open-split-right')} /><WorkspaceMenuRow label="Open in Split Left" icon={SidebarToggleGlyph} onClick={() => invoke('open-split-left')} /><WorkspaceMenuDivider /></>}
    <WorkspaceMenuRow label="New File" icon={ScaffoldGlyph} onClick={() => invoke('new-file')} />
    <WorkspaceMenuRow label="New Folder" icon={AddRepositoryGlyph} onClick={() => invoke('new-folder')} />
    <WorkspaceMenuDivider />
    {!target.isRoot && !isRemote && <WorkspaceMenuRow label="Copy" icon={CopyGlyph} onClick={() => invoke('copy')} />}
    <WorkspaceMenuRow label="Copy Path" icon={CopyGlyph} onClick={() => invoke('copy-path')} />
    <WorkspaceMenuRow label="Copy Relative Path" icon={CopyGlyph} onClick={() => invoke('copy-relative-path')} />
    <WorkspaceMenuDivider />
    <WorkspaceMenuRow label="Open in Terminal" icon={ToolGlyph} onClick={() => invoke('open-terminal')} />
    {!target.isRoot && !isRemote && <WorkspaceMenuRow label="Reveal in Finder" icon={OpenRefGlyph} onClick={() => invoke('reveal')} />}
    {!target.isRoot && !target.managed && <><WorkspaceMenuDivider /><WorkspaceMenuRow label="Rename" icon={EditGlyph} onClick={() => invoke('rename')} /><WorkspaceMenuDivider /><WorkspaceMenuRow label={isRemote ? 'Delete permanently' : 'Delete'} icon={ForgetGlyph} destructive onClick={() => invoke('delete')} /></>}
  </WorkspacePopoverMenu>;
}
