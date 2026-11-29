import { WorkspaceEntryNameDialog } from '../files/components/WorkspaceEntryNameDialog.js';
import { WorkspaceEntryTrashDialog } from '../files/components/WorkspaceEntryTrashDialog.js';
import { WorkspaceFileContextMenu } from '../files/components/WorkspaceFileContextMenu.js';
import type { WorkspaceEntryActions } from '../files/useWorkspaceEntryActions.js';

/** Keeps workspace-entry controls mounted while any right-rail destination is selected. */
export function WorkspaceRightPanelEntryOverlays({ actions }: { actions: WorkspaceEntryActions }): React.JSX.Element {
  return <>
    <WorkspaceFileContextMenu target={actions.fileMenuTarget} trigger={() => actions.fileMenuTriggerRef.current}
      onAction={actions.selectFileAction} onDismiss={actions.dismissFileMenu} />
    <WorkspaceEntryNameDialog mode={actions.nameDialog?.mode ?? null}
      initialName={actions.nameDialog?.mode === 'rename' ? actions.nameDialog.target.name : ''}
      busy={actions.fileActionBusy} error={actions.nameDialog ? actions.fileActionError : null}
      onClose={actions.closeEntryNameDialog} onSubmit={(name) => void actions.submitEntryName(name)} />
    <WorkspaceEntryTrashDialog entryName={actions.trashTarget?.name ?? null} entryPath={actions.trashTarget?.path ?? null}
      dirtyCount={actions.trashTarget ? actions.entryStatus(actions.trashTarget.path).dirtyCount : 0}
      busy={actions.fileActionBusy} error={actions.trashTarget ? actions.fileActionError : null}
      onClose={actions.closeEntryTrashDialog} onConfirm={() => void actions.confirmMoveToTrash()} />
  </>;
}
