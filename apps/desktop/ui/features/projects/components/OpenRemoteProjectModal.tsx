import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';

import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { formatHostDisplayPath, isRemoteHostId } from '../../../entities/ssh-host/public.js';
import { errorMessage, type OperationSnapshot } from '../../../platform/tauri/operations.js';
import { pickFolder } from '../../../platform/tauri/projects/picker.js';
import { startRegisterRepository } from '../../../platform/tauri/projects/starts.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';
import { showErrorToast } from '../../../components/toast.js';
import { RemoteFolderBrowserModal, RunOnSelector } from '../../hosts/public.js';
import { useManagedOperation } from '../hooks/use-managed-operation.js';
import { useHostDefaultLocation } from '../hooks/useHostDefaultLocation.js';
import { isCancelledReason, toHostTargetPath } from '../model/ssh-project.js';
import { ProgressModal } from './ProgressModal.js';

export interface OpenRemoteProjectModalProps {
  open: boolean;
  initialHostId?: string;
  defaultLocation?: string;
  onClose: () => void;
  onCompleted: (repository: Repository) => void | Promise<void>;
  onBrowseLocal?: () => Promise<string | null>;
  onStartRegister?: (path: string, hostId?: string) => Promise<OperationSnapshot<Repository>>;
  completionOperation?: OperationSnapshot | null;
  onCancelCompletion?: () => Promise<void>;
}

export function OpenRemoteProjectModal(props: OpenRemoteProjectModalProps): React.JSX.Element | null {
  if (!props.open) return null;
  return <OpenRemoteProjectModalContent {...props} />;
}

function OpenRemoteProjectModalContent({
  open,
  initialHostId,
  defaultLocation = '',
  onClose,
  onCompleted,
  onBrowseLocal = () => pickFolder('Open Project'),
  onStartRegister = startRegisterRepository,
  completionOperation,
  onCancelCompletion,
}: OpenRemoteProjectModalProps): React.JSX.Element {
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);

  const {
    hostId,
    location,
    setLocation,
    remoteBrowserOpen,
    setRemoteBrowserOpen,
    handleHostChange,
    hostOffline,
  } = useHostDefaultLocation({ open, initialHostId, localDefault: defaultLocation });

  const isRemote = isRemoteHostId(hostId);
  const displayPath = formatHostDisplayPath(location);

  const operation = useManagedOperation<Repository>((terminal) => {
    if (terminal.state === 'succeeded' && terminal.result) {
      setFinalizing(true);
      setCompletionError(null);
      void Promise.resolve(onCompleted(terminal.result))
        .then(onClose)
        .catch((reason: unknown) => {
          if (isCancelledReason(reason)) onClose();
          else setCompletionError(errorMessage(reason, 'Could not open this project. Please try again.'));
        })
        .finally(() => setFinalizing(false));
    } else if (terminal.state === 'cancelled') {
      onClose();
    } else if (terminal.state === 'failed' || terminal.state === 'timed_out') {
      showErrorToast("Couldn't open that folder as a project. Check the path and try again.", 'project:open');
    }
  });

  const handleBrowse = (): void => {
    if (isRemote) {
      setRemoteBrowserOpen(true);
      return;
    }
    void onBrowseLocal()
      .then((picked) => {
        if (picked) {
          setLocation(picked);
          setValidationError(null);
        }
      })
      .catch(() => {
        showErrorToast("Couldn't open folder picker. Try again.", 'project:picker');
      });
  };

  const submit = async (): Promise<void> => {
    setCompletionError(null);
    if (!displayPath.trim()) {
      setValidationError('Choose a project folder.');
      return;
    }
    const targetPath = toHostTargetPath(hostId, displayPath);
    await operation.start(() =>
      isRemote ? onStartRegister(targetPath, hostId) : onStartRegister(targetPath),
    );
  };

  const activeError = validationError ?? completionError ?? operation.startError;
  const active = operation.isActive || finalizing;
  const visibleOperation = completionOperation ?? operation.snapshot;
  const cancelling = visibleOperation?.state === 'cancelling';
  const requestClose = (): void => {
    if (operation.isActive || finalizing) setConfirmCancel(true);
    else onClose();
  };
  const cancelActive = (): void => {
    if (finalizing && onCancelCompletion) void onCancelCompletion();
    else void operation.cancel();
  };

  return (
    <>
      {visibleOperation && (
        <ProgressModal
          open={open && active}
          operation={visibleOperation}
          onCancel={confirmCancel ? cancelActive : () => setConfirmCancel(true)}
          cancelling={cancelling}
          confirmCancel={confirmCancel}
          onDismissConfirm={() => setConfirmCancel(false)}
          cancelCopy="Exec will stop opening this folder. Your files will remain untouched."
        />
      )}
      <Modal
        open={open && !active}
        title="Open Project"
        subtitle={isRemote ? 'Open an existing Git repository on the selected SSH host.' : 'Open an existing Git repository on This Mac.'}
        onClose={requestClose}
        onSubmit={() => void submit()}
        footer={
          <HStack gap={2} hAlign="end">
            <Button label="Cancel" variant="secondary" size="sm" onClick={requestClose} />
            <Button
              type="submit"
              label="Open Project"
              variant="primary"
              size="sm"
              isDisabled={!displayPath.trim() || hostOffline}
            >
              Open Project  ⌘⏎
            </Button>
          </HStack>
        }
      >
        <VStack gap={4}>
          {activeError && (
            <ErrorNotice
              title={activeError}
              onDismiss={() => {
                setValidationError(null);
                setCompletionError(null);
                operation.reset();
              }}
            />
          )}
          <RunOnSelector value={hostId} onChange={handleHostChange} allowConnectNew label="Run on" />
          <HStack gap={2} vAlign="end">
            <div className="min-w-0 flex-1">
              <TextInput
                label="Project folder"
                value={displayPath}
                onChange={(value) => {
                  setLocation(value);
                  setValidationError(null);
                }}
                placeholder={isRemote ? '/home/user/projects/my-app' : '/Users/me/projects/my-app'}
                description="Choose an existing Git repository folder."
                hasAutoFocus
                isRequired
              />
            </div>
            <Button label="Browse" variant="secondary" onClick={handleBrowse} />
          </HStack>
        </VStack>
      </Modal>
      {isRemote && remoteBrowserOpen && (
        <RemoteFolderBrowserModal
          open={remoteBrowserOpen}
          hostId={hostId}
          initialPath={displayPath || undefined}
          title="Open Project"
          onClose={() => setRemoteBrowserOpen(false)}
          onSelect={(picked) => {
            setLocation(formatHostDisplayPath(picked));
            setValidationError(null);
            setRemoteBrowserOpen(false);
          }}
        />
      )}
    </>
  );
}
