import { WorkspaceRailBranches } from '../rail/WorkspaceRailBranches.js';
import { WorkspaceRailDestinations } from '../rail/WorkspaceRailDestinations.js';
import { WorkspaceRailShell } from '../rail/WorkspaceRailShell.js';
import { WorkspaceRightPanelChanges } from './WorkspaceRightPanelChanges.js';
import { WorkspaceRightPanelEntryOverlays } from './WorkspaceRightPanelEntryOverlays.js';
import { WorkspaceRightPanelFiles } from './WorkspaceRightPanelFiles.js';
import { WorkspaceRightPanelPlans } from './WorkspaceRightPanelPlans.js';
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
  return <WorkspaceRailShell onResizeWidth={props.onResizeWidth} header={
    <WorkspaceRailDestinations activeTab={controller.tab} hasRepository={!!props.repository}
      reviewCommentCount={controller.workspaceReview.currentCommentCount} onSelect={controller.selectRailDestination} />
  }>
    <WorkspaceRailBranches tab={controller.tab}
      plan={<WorkspaceRightPanelPlans repository={props.repository} thread={props.thread} activePlanId={props.activePlanId}
        onOpenPlan={props.onOpenPlan} onPlanInspectorHostChange={props.onPlanInspectorHostChange}
        planWork={props.planWork} planView={controller.planView} setPlanView={controller.setPlanView} />}
      sessions={<WorkspaceRightPanelSessions repository={props.repository} thread={props.thread}
        activeConversationId={props.activeConversationId} onNewConversation={props.onNewConversation}
        onResumeAgentSession={props.onResumeAgentSession} onContinueAgentSession={props.onContinueAgentSession}
        onManageAgents={props.onManageAgents} />}
      changes={<WorkspaceRightPanelChanges rootPath={props.rootPath} rootLabel={rootLabel} thread={props.thread}
        unsavedChanges={props.unsavedChanges} fileTree={controller.fileTree} gitChanges={controller.gitChanges}
        entryActions={controller.entryActions} workspaceReview={controller.workspaceReview} changesView={controller.changesView}
        collapsedChangeFolders={controller.collapsedChangeFolders} openingReviewCommentId={controller.openingReviewCommentId}
        reviewFilterPath={controller.reviewFilterPath} reviewFindingOpenError={controller.reviewFindingOpenError} sectionCollapsed={controller.sectionCollapsed}
        tabIsChanges={controller.tab === 'changes'} toggleSection={controller.toggleSection}
        toggleChangeFolder={controller.toggleChangeFolder} onChangesViewChange={controller.setChangesView}
        onOpenReviewFindingFromController={controller.openReviewFinding} onReviewFilterPathChange={controller.setReviewFilterPath}
        onOpenChange={props.onOpenChange} onOpenUnsavedChange={props.onOpenUnsavedChange}
        onAttachReviewContext={props.onAttachReviewContext}
        onOpenReviewSettings={props.onOpenReviewSettings} />}
      files={<WorkspaceRightPanelFiles rootPath={props.rootPath} rootLabel={rootLabel} activeFilePath={props.activeFilePath}
        fileTree={controller.fileTree} fileSearch={controller.fileSearch} entryActions={controller.entryActions}
        sectionCollapsed={controller.sectionCollapsed} tabIsFiles={controller.tab === 'all'} toggleSection={controller.toggleSection}
        onOpenFile={props.onOpenFile} />}
    />
    <WorkspaceRightPanelEntryOverlays actions={controller.entryActions} />
  </WorkspaceRailShell>;
}
