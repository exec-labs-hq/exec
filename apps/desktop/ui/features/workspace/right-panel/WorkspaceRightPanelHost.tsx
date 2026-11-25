import { WorkspaceRailBranches } from '../rail/WorkspaceRailBranches.js';
import { WorkspaceRailDestinations } from '../rail/WorkspaceRailDestinations.js';
import { WorkspaceRailShell } from '../rail/WorkspaceRailShell.js';
import { WorkspaceRightPanelChanges } from './WorkspaceRightPanelChanges.js';
import { WorkspaceRightPanelEntryOverlays } from './WorkspaceRightPanelEntryOverlays.js';
import { WorkspaceRightPanelFiles } from './WorkspaceRightPanelFiles.js';
import { WorkspaceRightPanelSessions } from './WorkspaceRightPanelSessions.js';
import type { RightPanelProps } from './model.js';
import { useWorkspaceRightPanelController } from './useWorkspaceRightPanelController.js';

function workspaceRootLabel(rootPath: string | null, repositoryName: string | undefined): string {
  if (repositoryName) return repositoryName;
  if (!rootPath) return 'Project';
  const normalized = rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized.split('/').filter(Boolean).at(-1) ?? 'Project';
}

/** Final Workspace-owned right rail host. Callers retain the temporary explicit RightPanel contract. */
export function WorkspaceRightPanelHost(props: RightPanelProps): React.JSX.Element {
  const controller = useWorkspaceRightPanelController(props);
  const rootLabel = workspaceRootLabel(props.rootPath, props.repository?.name);
  return <WorkspaceRailShell width={props.width} onResizeWidth={props.onResizeWidth} header={
    <WorkspaceRailDestinations activeTab={controller.tab}
      onSelect={controller.selectRailDestination} trailing={props.headerAction} />
  }>
    <WorkspaceRailBranches tab={controller.tab}
      sessions={<WorkspaceRightPanelSessions repository={props.repository} thread={props.thread}
        activeConversationId={props.activeConversationId} onNewConversation={props.onNewConversation}
        onResumeAgentSession={props.onResumeAgentSession} onContinueAgentSession={props.onContinueAgentSession}
        onManageAgents={props.onManageAgents} />}
      changes={<WorkspaceRightPanelChanges key={props.rootPath} rootPath={props.rootPath}
        unsavedChanges={props.unsavedChanges}
        onWorkspaceFilesChanged={props.onWorkspaceFilesChanged} changesVersion={props.changesVersion}
        onOpenChange={props.onOpenChange} onOpenUnsavedChange={props.onOpenUnsavedChange}
        onRequestReview={props.onRequestReview} repository={props.repository} thread={props.thread}
        onOpenWorkspacePath={props.onOpenWorkspacePath} />}
      files={<WorkspaceRightPanelFiles thread={props.thread} rootPath={props.rootPath} rootLabel={rootLabel} activeFilePath={props.activeFilePath}
        fileTree={controller.fileTree} fileSearch={controller.fileSearch} entryActions={controller.entryActions}
        sectionCollapsed={controller.sectionCollapsed} tabIsFiles={controller.tab === 'all'} toggleSection={controller.toggleSection}
        onOpenFile={props.onOpenFile} />}
    />
    <WorkspaceRightPanelEntryOverlays actions={controller.entryActions} />
  </WorkspaceRailShell>;
}
