import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';

import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { formatHostDisplayPath, isRemoteHostId } from '../../../entities/ssh-host/public.js';
import { errorMessage, type OperationSnapshot } from '../../../platform/tauri/operations.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';
import { showErrorToast } from '../../../components/toast.js';
import { RemoteFolderBrowserModal, RunOnSelector } from '../../hosts/public.js';
import { useManagedOperation } from '../hooks/use-managed-operation.js';
import { useHostDefaultLocation } from '../hooks/useHostDefaultLocation.js';
import { isCancelledReason, toHostTargetPath, validRepositoryUrl } from '../model/ssh-project.js';
import { ProgressModal } from './ProgressModal.js';

interface OpenGitHubModalProps {
  open: boolean;
  defaultLocation: string;
  initialHostId?: string;
  onClose: () => void;
  onBrowse: () => Promise<string | null>;
  onStartClone: (url: string, location: string, hostId?: string) => Promise<OperationSnapshot<Repository>>;
  onCompleted: (repository: Repository) => Promise<void>;
  completionOperation?: OperationSnapshot | null;
  onCancelCompletion?: () => Promise<void>;
  onConnectGitHub: () => void;
}

export function OpenGitHubModal({
  open,
  defaultLocation,
  initialHostId,
  onClose,
  onBrowse,
  onStartClone,
  onCompleted,
  completionOperation,
  onCancelCompletion,
  onConnectGitHub,
}: OpenGitHubModalProps): React.JSX.Element {
  const [url, setUrl] = useState('');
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

  const operation = useManagedOperation<Repository>((terminal) => {
    if (terminal.state === 'succeeded' && terminal.result) {
      setUrl('');
      setFinalizing(true);
      setCompletionError(null);
      void onCompleted(terminal.result)
        .then(onClose)
        .catch((reason: unknown) => {
          if (isCancelledReason(reason)) onClose();
          else setCompletionError(errorMessage(reason, 'Could not clone this repository. Please try again.'));
        })
        .finally(() => setFinalizing(false));
    } else if (terminal.state === 'cancelled') {
      onClose();
    } else if (terminal.state === 'failed' || terminal.state === 'timed_out') {
      showErrorToast("Couldn't clone repository. Check the URL and your network, then try again.", 'project:clone');
    }
  });

  useEffect(() => {
    if (!open) {
      setConfirmCancel(false);
      setCompletionError(null);
      setValidationError(null);
      operation.reset();
    }
  }, [open, operation.reset]);

  const isRemote = isRemoteHostId(hostId);
  const displayLocation = formatHostDisplayPath(location);
  const requestClose = (): void => {
    if (operation.isActive || finalizing) setConfirmCancel(true);
    else onClose();
  };

  const handleBrowse = (): void => {
    if (isRemote) {
      setRemoteBrowserOpen(true);
      return;
    }
    void onBrowse()
      .then((value) => value && setLocation(value))
      .catch(() => {
        showErrorToast("Couldn't open folder picker. Try again.", 'project:picker');
      });
  };

  const submit = async (): Promise<void> => {
    setCompletionError(null);
    if (!validRepositoryUrl(url)) {
      setValidationError('Enter a valid HTTPS or SSH Git repository URL.');
      return;
    }
    if (!displayLocation.trim()) {
      setValidationError('Choose a clone location.');
      return;
    }
    const targetLocation = toHostTargetPath(hostId, displayLocation);
    await operation.start(() =>
      isRemote ? onStartClone(url.trim(), targetLocation, hostId) : onStartClone(url.trim(), targetLocation),
    );
  };

  const activeError = validationError ?? completionError ?? operation.startError;
  const active = operation.isActive || finalizing;
  const visibleOperation = completionOperation ?? operation.snapshot;
  const cancelling = visibleOperation?.state === 'cancelling';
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
          cancelCopy="Exec will stop Git and remove the incomplete folder. Nothing will continue in the background."
        />
      )}
      <Modal
        open={open && !active}
        title="Clone GitHub repository"
        subtitle={isRemote ? 'Clone onto the selected SSH host and start a new thread.' : 'Clone into a local folder and start a new thread.'}
        onClose={requestClose}
        onSubmit={() => void submit()}
        footer={
          <HStack gap={2} hAlign="end">
            <Button
              type="submit"
              label="Clone repository"
              variant="primary"
              isDisabled={!url.trim() || !displayLocation.trim() || hostOffline}
            >
              Clone repository  ⌘⏎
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
          <TextInput
            label="Repository URL"
            value={url}
            onChange={(value) => {
              setUrl(value);
              setValidationError(null);
            }}
            placeholder="https://github.com/user/repo.git"
            description="Supports HTTPS or SSH URLs, including git@github.com:org/repo.git."
            hasAutoFocus
            isRequired
          />
          <section aria-labelledby="recent-repositories-label">
            <h3 id="recent-repositories-label" className="mb-2 text-xs font-medium text-foreground">
              Recent repos
            </h3>
            <div className="flex items-center gap-4 rounded-card border border-border px-3.5 py-3">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                Connect GitHub to list your repositories.
              </p>
              <Button label="Connect GitHub" variant="secondary" size="sm" onClick={onConnectGitHub} />
            </div>
          </section>
          <HStack gap={2} vAlign="end">
            <div className="min-w-0 flex-1">
              <TextInput
                label="Clone location"
                value={displayLocation}
                onChange={setLocation}
                placeholder={isRemote ? '/home/user/exec/repositories' : '/Users/me/exec/repositories'}
                description="You can choose another folder."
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
          initialPath={displayLocation || undefined}
          title="Choose clone location"
          onClose={() => setRemoteBrowserOpen(false)}
          onSelect={(picked) => {
            setLocation(formatHostDisplayPath(picked));
            setRemoteBrowserOpen(false);
          }}
        />
      )}
    </>
  );
}
