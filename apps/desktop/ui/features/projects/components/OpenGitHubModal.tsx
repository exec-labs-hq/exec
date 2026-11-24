import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';

import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { errorMessage, type OperationSnapshot } from '../../../platform/tauri/operations.js';
import { useManagedOperation } from '../hooks/use-managed-operation.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';
import { showErrorToast } from '../../../components/toast.js';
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

function isCancelledReason(reason: unknown): boolean {
  if (reason instanceof Error) return reason.name === 'cancelled' || /cancel/i.test(reason.message);
  if (typeof reason === 'string') return /cancel/i.test(reason);
  if (typeof reason === 'object' && reason !== null) {
    const code = 'code' in reason && typeof reason.code === 'string' ? reason.code : '';
    const message = 'message' in reason && typeof reason.message === 'string' ? reason.message : '';
    return /cancel/i.test(code) || /cancel/i.test(message);
  }
  return false;
}

export function OpenGitHubModal({ open, defaultLocation, onClose, onBrowse, onStartClone, onCompleted, completionOperation, onCancelCompletion, onConnectGitHub }: OpenGitHubModalProps): React.JSX.Element {
  const [url, setUrl] = useState('');
  const [location, setLocation] = useState(defaultLocation);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  const operation = useManagedOperation<Repository>((terminal) => {
    if (terminal.state === 'succeeded' && terminal.result) {
      setUrl(''); setFinalizing(true); setCompletionError(null);
      void onCompleted(terminal.result).then(onClose).catch((reason: unknown) => {
        if (isCancelledReason(reason)) onClose();
        else setCompletionError(errorMessage(reason, 'Could not clone this repository. Please try again.'));
      }).finally(() => setFinalizing(false));
    } else if (terminal.state === 'cancelled') {
      onClose();
    } else if (terminal.state === 'failed' || terminal.state === 'timed_out') {
      showErrorToast("Couldn't clone repository. Check the URL and your network, then try again.", 'project:clone');
    }
  });

  useEffect(() => {
    if (open && !location) setLocation(defaultLocation);
    if (!open) { setConfirmCancel(false); setCompletionError(null); setValidationError(null); operation.reset(); }
  }, [defaultLocation, location, open, operation.reset]);

  const requestClose = (): void => { if (operation.isActive || finalizing) setConfirmCancel(true); else onClose(); };
  const submit = async (): Promise<void> => {
    setCompletionError(null);
    if (!validRepositoryUrl(url)) { setValidationError('Enter a valid HTTPS or SSH Git repository URL.'); return; }
    if (!location.trim()) { setValidationError('Choose a clone location.'); return; }
    await operation.start(() => onStartClone(url.trim(), location.trim()));
  };
  const activeError = validationError ?? completionError ?? operation.startError;
  const active = operation.isActive || finalizing;
  const visibleOperation = completionOperation ?? operation.snapshot;
  const cancelling = visibleOperation?.state === 'cancelling';
  const cancelActive = (): void => { if (finalizing && onCancelCompletion) void onCancelCompletion(); else void operation.cancel(); };
  return <>
    {visibleOperation && <ProgressModal open={open && active} operation={visibleOperation} onCancel={confirmCancel ? cancelActive : () => setConfirmCancel(true)} cancelling={cancelling} confirmCancel={confirmCancel} onDismissConfirm={() => setConfirmCancel(false)} cancelCopy="Exec will stop Git and remove the incomplete folder. Nothing will continue in the background." />}
    <Modal open={open && !active} title="Clone GitHub repository" subtitle="Clone into a local folder and start a new thread." onClose={requestClose} onSubmit={() => void submit()} footer={<HStack gap={2} hAlign="end"><Button type="submit" label="Clone repository" variant="primary" isDisabled={!url.trim() || !location.trim()}>Clone repository  ⌘⏎</Button></HStack>}>
      <VStack gap={4}>
        {activeError && <ErrorNotice title={activeError} onDismiss={() => { setValidationError(null); setCompletionError(null); operation.reset(); }} />}
        <TextInput label="Repository URL" value={url} onChange={(value) => { setUrl(value); setValidationError(null); }} placeholder="https://github.com/user/repo.git" hasAutoFocus isRequired />
        <section aria-labelledby="recent-repositories-label"><h3 id="recent-repositories-label" className="mb-2 text-[13px] font-medium text-foreground">Recent repos</h3><div className="flex items-center gap-4 rounded-card border border-border px-3.5 py-3"><p className="min-w-0 flex-1 text-[13px] text-muted-foreground">Connect GitHub to list your repositories.</p><Button label="Connect GitHub" variant="secondary" size="sm" onClick={onConnectGitHub} /></div></section>
        <HStack gap={2} vAlign="end"><div className="min-w-0 flex-1"><TextInput label="Clone location" value={location} onChange={setLocation} placeholder="/Users/me/exec/repositories" description="You can choose another folder." isRequired /></div><Button label="Browse" variant="secondary" onClick={() => void onBrowse().then((value) => value && setLocation(value)).catch(() => { showErrorToast("Couldn't open folder picker. Try again.", 'project:picker'); })} /></HStack>
      </VStack>
    </Modal>
  </>;
}
