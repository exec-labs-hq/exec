import type { ComponentProps } from 'react';

import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { useLoops } from '../../loops/public.js';
import { ProjectDeletionDialog } from './ProjectDeletionDialog.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';

import type { RepositoryAction } from '../hooks/useRepositoryFlow.js';
import { OpenGitHubModal } from './OpenGitHubModal.js';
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
  repositoryDeleteTargetId,
  repositories,
  onDeleteTargetChange,
  onDeleteRepository,
}: ProjectFlowOverlaysProps): React.JSX.Element {
  const { loops, status, refresh } = useLoops();
  return (
    <>
      {(repositoryFlowError || taskWorkspaceError) && (
        <div className="fixed left-1/2 top-12 z-[90] flex max-h-[calc(100dvh-64px)] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 flex-col gap-2 overflow-y-auto">
          {repositoryFlowError && <ErrorNotice
            title="Couldn't complete that action"
            description={repositoryFlowError}
            onDismiss={onDismissRepositoryFlowError}
            className="shadow-floating"
            action={onRetryRepositoryFlowError ? { label: 'Try again', onClick: onRetryRepositoryFlowError } : undefined}
          />}
          {taskWorkspaceError && <ErrorNotice
            title="Tasks could not be updated"
            description={taskWorkspaceError}
            onDismiss={onDismissTaskWorkspaceError}
            className="shadow-floating"
          />}
        </div>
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
