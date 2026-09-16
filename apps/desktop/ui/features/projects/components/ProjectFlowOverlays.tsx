import type { ComponentProps } from 'react';

import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';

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
  taskWorkspaceError: string | null;
  onDismissTaskWorkspaceError: () => void;
  repositoryFlowBusy: boolean;
  repositoryOperation: OperationSnapshot | null;
  repositoryAction: RepositoryAction | null;
  onCancelOperation: (operationId: string) => void;
  openGitHub: OpenGitHubModalProps;
  quickStart: QuickStartModalProps;
  repositoryDeleteTargetId: string | null;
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
  taskWorkspaceError,
  onDismissTaskWorkspaceError,
  repositoryFlowBusy,
  repositoryOperation,
  repositoryAction,
  onCancelOperation,
  openGitHub,
  quickStart,
  repositoryDeleteTargetId,
  onDeleteTargetChange,
  onDeleteRepository,
}: ProjectFlowOverlaysProps): React.JSX.Element {
  return (
    <>
      {repositoryFlowError && (
        <div className="fixed left-1/2 top-12 z-[90] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 shadow-floating">
          <Banner
            status="error"
            title="Couldn’t complete that action"
            description={repositoryFlowError}
            container="card"
            isDismissable
            onDismiss={onDismissRepositoryFlowError}
          />
        </div>
      )}
      {taskWorkspaceError && (
        <div className="fixed left-1/2 top-12 z-[90] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 shadow-floating">
          <Banner
            status="error"
            title="Tasks could not be updated"
            description={taskWorkspaceError}
            container="card"
            isDismissable
            onDismiss={onDismissTaskWorkspaceError}
          />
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
      <AlertDialog
        isOpen={repositoryDeleteTargetId !== null}
        onOpenChange={(open) => {
          if (!open) onDeleteTargetChange(null);
        }}
        title="Delete this Project?"
        description="Its Exec workspaces and conversations will be removed. Repository files will stay on disk."
        actionLabel="Delete Project"
        cancelLabel="Keep Project"
        actionVariant="destructive"
        onAction={() => {
          const repositoryId = repositoryDeleteTargetId;
          onDeleteTargetChange(null);
          if (repositoryId) onDeleteRepository(repositoryId);
        }}
      />
    </>
  );
}
