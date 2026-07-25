import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { Project } from '../workspace-model.js';
import type { OperationSnapshot } from '../../shared/operations.js';
import { useManagedOperation } from '../../shared/react/use-managed-operation.js';
import { Modal } from './Modal.js';
import { OperationStatus } from './OperationStatus.js';

interface OpenGitHubModalProps {
  open: boolean;
  defaultLocation: string;
  onClose: () => void;
  onBrowse: () => Promise<string | null>;
  onStartClone: (url: string, location: string) => Promise<OperationSnapshot<Project>>;
  onCompleted: (project: Project) => Promise<void>;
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
  const operation = useManagedOperation<Project>((terminal) => {
    if (terminal.state === 'succeeded' && terminal.result) {
      setUrl('');
      setFinalizing(true);
      setCompletionError(null);
      void onCompleted(terminal.result)
        .then(onClose)
        .catch((reason: unknown) => {
          const message = reason instanceof Error ? reason.message : String(reason);
          if (/cancel/i.test(message)) onClose();
          else setCompletionError(message);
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
    <Modal
      open={open}
      title="Clone GitHub repo"
      subtitle="Clone a repository into a local folder and start a thread."
      onClose={requestClose}
      onSubmit={() => void submit()}
      busy={active}
      footer={
        confirmCancel ? (
          <HStack gap={2} hAlign="end">
            <Button label="Keep running" variant="secondary" isDisabled={cancelling} onClick={() => setConfirmCancel(false)} />
            <Button label={cancelling ? 'Stopping…' : 'Cancel and close'} variant="destructive" isLoading={cancelling} isDisabled={cancelling} onClick={cancelActive} />
          </HStack>
        ) : active ? (
          <HStack hAlign="end">
            <Button label="Cancel and close" variant="secondary" onClick={() => setConfirmCancel(true)} />
          </HStack>
        ) : (
          <HStack gap={2} hAlign="end">
            <Button
              type="submit"
              label="Clone repo"
              variant="primary"
              isDisabled={!url.trim() || !location.trim()}
            >
              Clone repo  ⌘⏎
            </Button>
          </HStack>
        )
      }
    >
      <VStack gap={4}>
        {confirmCancel && (
          <div role="alertdialog" aria-label="Cancel repository clone?" className="rounded-lg border border-border bg-muted/40 px-3 py-3 text-[12px] text-foreground">
            <strong className="block font-medium">Cancel repository clone?</strong>
            <span className="mt-1 block text-muted-foreground">Vox will stop Git and remove the incomplete folder. Nothing will continue in the background.</span>
          </div>
        )}
        {visibleOperation && <OperationStatus operation={visibleOperation} />}
        {completionError && <div role="alert" className="rounded-md border border-destructive/30 px-3 py-2 text-[12px] text-foreground">{completionError}</div>}
        {!active && operation.snapshot?.state !== 'succeeded' && (
          <>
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
              <div className="flex items-center gap-4 rounded-lg border border-border px-3.5 py-3">
                <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">Connect GitHub to list your repositories.</p>
                <Button label="Connect GitHub" variant="secondary" size="sm" onClick={onConnectGitHub} />
              </div>
            </section>
            <HStack gap={2} vAlign="end">
              <div className="min-w-0 flex-1">
                <TextInput label="Location" value={location} onChange={setLocation} placeholder="/Users/me/code" isRequired />
              </div>
              <Button label="Browse" variant="secondary" onClick={() => void onBrowse().then((value) => value && setLocation(value))} />
            </HStack>
          </>
        )}
      </VStack>
    </Modal>
  );
}
