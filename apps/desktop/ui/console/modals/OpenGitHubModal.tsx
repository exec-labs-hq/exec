import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { Repository } from '../workspace-model.js';
import { errorMessage, type OperationSnapshot } from '../../shared/operations.js';
import { useManagedOperation } from '../../shared/react/use-managed-operation.js';
import { Modal } from './Modal.js';
import { ProgressModal } from './ProgressModal.js';

interface OpenGitHubModalProps {
  open: boolean;
  defaultLocation: string;
  onClose: () => void;
  onBrowse: () => Promise<string | null>;
  onStartClone: (url: string, location: string) => Promise<OperationSnapshot<Repository>>;
  onCompleted: (repository: Repository) => Promise<void>;
  completionOperation?: OperationSnapshot | null;
  onCancelCompletion?: () => Promise<void>;
  onConnectGitHub: () => void;
}

function validRepositoryUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ['https:', 'ssh:'].includes(url.protocol) && url.pathname.split('/').filter(Boolean).length >= 2;
  } catch {
    return false;
  }
}

export function OpenGitHubModal({
  open,
  defaultLocation,
  onClose,
  onBrowse,
  onStartClone,
  onCompleted,
  completionOperation,
  onCancelCompletion,
  onConnectGitHub,
}: OpenGitHubModalProps): React.JSX.Element {
  const [url, setUrl] = useState('');
  const [location, setLocation] = useState(defaultLocation);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  const operation = useManagedOperation<Repository>((terminal) => {
    if (terminal.state === 'succeeded' && terminal.result) {
      setUrl('');
      setFinalizing(true);
      setCompletionError(null);
      void onCompleted(terminal.result)
        .then(onClose)
        .catch((reason: unknown) => {
          const message = reason instanceof Error ? reason.message : String(reason);
          if (/cancel/i.test(message)) onClose();
          else setCompletionError(errorMessage(reason, 'Could not clone this repository. Please try again.'));
        })
        .finally(() => setFinalizing(false));
    } else if (terminal.state === 'cancelled') {
      onClose();
    }
  });

  useEffect(() => {
    if (open && !location) setLocation(defaultLocation);
    if (!open) {
      setConfirmCancel(false);
      operation.reset();
    }
  }, [defaultLocation, location, open, operation.reset]);

  const requestClose = (): void => {
    if (operation.isActive || finalizing) setConfirmCancel(true);
    else onClose();
  };

  const submit = async (): Promise<void> => {
    if (!validRepositoryUrl(url)) {
      setValidationError('Enter a valid HTTPS or SSH Git repository URL.');
      return;
    }
    if (!location.trim()) {
      setValidationError('Choose a clone location.');
      return;
    }
    await operation.start(() => onStartClone(url.trim(), location.trim()));
  };

  const error = validationError ?? operation.startError;
  const active = operation.isActive || finalizing;
  const visibleOperation = completionOperation ?? operation.snapshot;
  const cancelling = visibleOperation?.state === 'cancelling';
  const cancelActive = (): void => {
    if (finalizing && onCancelCompletion) void onCancelCompletion();
    else void operation.cancel();
  };
  return (
    <>
      {/* Compact progress overlay — shown only while the operation is running */}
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

      {/* Full form — hidden while operation is running */}
      <Modal
        open={open && !active}
        title="Clone GitHub repository"
        subtitle="Clone into a local folder and start a new thread."
        onClose={requestClose}
        onSubmit={() => void submit()}
        footer={
          <HStack gap={2} hAlign="end">
            <Button
              type="submit"
              label="Clone repository"
              variant="primary"
              isDisabled={!url.trim() || !location.trim()}
            >
              Clone repository  ⌘⏎
            </Button>
          </HStack>
        }
      >
        <VStack gap={4}>
          {completionError && <div role="alert" className="rounded-sm border border-destructive/30 px-3 py-2 text-[12px] text-foreground">{completionError}</div>}
          <TextInput
            label="Repository URL"
            value={url}
            onChange={(value) => { setUrl(value); setValidationError(null); }}
            placeholder="https://github.com/user/repo.git"
            hasAutoFocus
            isRequired
            status={error ? { type: 'error', message: error } : undefined}
          />
          <section aria-labelledby="recent-repositories-label">
            <h3 id="recent-repositories-label" className="mb-2 text-[13px] font-medium text-foreground">Recent repos</h3>
            <div className="flex items-center gap-4 rounded-card border border-border px-3.5 py-3">
              <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">Connect GitHub to list your repositories.</p>
              <Button label="Connect GitHub" variant="secondary" size="sm" onClick={onConnectGitHub} />
            </div>
          </section>
          <HStack gap={2} vAlign="end">
            <div className="min-w-0 flex-1">
              <TextInput label="Clone location" value={location} onChange={setLocation} placeholder="/Users/me/exec/repositories" description="You can choose another folder." isRequired />
            </div>
            <Button label="Browse" variant="secondary" onClick={() => void onBrowse().then((value) => value && setLocation(value))} />
          </HStack>
        </VStack>
      </Modal>
    </>
  );
}
