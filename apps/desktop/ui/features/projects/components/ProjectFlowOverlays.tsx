import type { ComponentProps } from 'react';

import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { useLoops } from '../../loops/public.js';
import { ProjectDeletionDialog } from './ProjectDeletionDialog.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';

import type { RepositoryAction } from '../hooks/useRepositoryFlow.js';
import { OpenGitHubModal } from './OpenGitHubModal.js';
import { OpenRemoteProjectModal, type OpenRemoteProjectModalProps } from './OpenRemoteProjectModal.js';
import { ProgressModal } from './ProgressModal.js';
import { QuickStartModal } from './QuickStartModal.js';
import type { OperationSnapshot } from '../../../platform/tauri/operations.js';

type OpenGitHubModalProps = Omit<ComponentProps<typeof OpenGitHubModal>, 'open'>;
type QuickStartModalProps = Omit<ComponentProps<typeof QuickStartModal>, 'open'>;

export interface ProjectFlowOverlaysProps {
  repositoryFlowError: string | null;
  onDismissRepositoryFlowError: () => void;
  onRetryRepositoryFlowError?: () => void | Promise<void>;
  taskWorkspaceError: string | null;
  onDismissTaskWorkspaceError: () => void;
  repositoryFlowBusy: boolean;
  repositoryOperation: OperationSnapshot | null;
  repositoryAction: RepositoryAction | null;
  onCancelOperation: (operationId: string) => void;
  openGitHub: OpenGitHubModalProps;
  quickStart: QuickStartModalProps;
  openProject?: Omit<OpenRemoteProjectModalProps, 'open'>;
  repositoryDeleteTargetId: string | null;
  repositories: readonly Repository[];
  onDeleteTargetChange: (repositoryId: string | null) => void;
  onDeleteRepository: (repositoryId: string) => void;
}

/**
 * Project-flow presentation only. Root state owns operation admission and all
 * callbacks, while this layer keeps action dialogs above generic progress.
 */
export function ProjectFlowOverlays({
  repositoryFlowError,
  onDismissRepositoryFlowError,
  onRetryRepositoryFlowError,
  taskWorkspaceError,
  onDismissTaskWorkspaceError,
  repositoryFlowBusy,
  repositoryOperation,
  repositoryAction,
  onCancelOperation,
  openGitHub,
  quickStart,
  openProject,
  repositoryDeleteTargetId,
  repositories,
  onDeleteTargetChange,
  onDeleteRepository,
}: ProjectFlowOverlaysProps): React.JSX.Element {
  const { loops, status, refresh } = useLoops();
  return (
    <>
      {repositoryFlowError && (
        <ErrorNotice
          title="Couldn't complete that action"
          description={repositoryFlowError}
          onDismiss={onDismissRepositoryFlowError}
          action={onRetryRepositoryFlowError ? { label: 'Try again', onClick: onRetryRepositoryFlowError } : undefined}
        />
      )}
      {taskWorkspaceError && (
        <ErrorNotice
          title="Tasks could not be updated"
          description={taskWorkspaceError}
          onDismiss={onDismissTaskWorkspaceError}
        />
      )}
      {repositoryFlowBusy && <span className="sr-only" role="status">Adding Project…</span>}
      {repositoryOperation && repositoryAction === null && (
        <ProgressModal
          open
          operation={repositoryOperation}
          onCancel={() => onCancelOperation(repositoryOperation.id)}
          cancelling={repositoryOperation.state === 'cancelling'}
        />
      )}
      <OpenGitHubModal open={repositoryAction === 'github'} {...openGitHub} />
      <QuickStartModal open={repositoryAction === 'quick-start'} {...quickStart} />
      <OpenRemoteProjectModal
        open={repositoryAction === 'open'}
        defaultLocation={openProject?.defaultLocation ?? openGitHub.defaultLocation}
        onClose={openProject?.onClose ?? openGitHub.onClose}
        onCompleted={openProject?.onCompleted ?? openGitHub.onCompleted}
        completionOperation={openProject?.completionOperation ?? openGitHub.completionOperation}
        onCancelCompletion={openProject?.onCancelCompletion ?? openGitHub.onCancelCompletion}
        {...openProject}
      />
      <ProjectDeletionDialog
        repository={repositories.find((repository) => repository.id === repositoryDeleteTargetId) ?? null}
        loops={loops}
        loopsStatus={status}
        onRetry={() => void refresh()}
        onClose={() => onDeleteTargetChange(null)}
        onDeleteRepository={onDeleteRepository}
      />
    </>
  );
}
