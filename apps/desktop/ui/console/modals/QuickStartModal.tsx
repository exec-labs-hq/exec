import { useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import { checkScaffoldRequirements, openExternalUrl, startInstallScaffoldRequirement, type ScaffoldTemplate } from '../../shared/ipc.js';
import { errorMessage, type OperationSnapshot } from '../../shared/operations.js';
import { useManagedOperation } from '../../shared/react/use-managed-operation.js';
import type { Repository } from '../workspace-model.js';
import { Modal } from './Modal.js';
import { ProgressModal } from './ProgressModal.js';

interface QuickStartModalProps {
  open: boolean;
  defaultParent: string;
  onClose: () => void;
  onBrowse: () => Promise<string | null>;
  onStartCreate: (name: string, parent: string, template: ScaffoldTemplate) => Promise<OperationSnapshot<Repository>>;
  onCompleted: (repository: Repository) => Promise<void>;
  completionOperation?: OperationSnapshot | null;
  onCancelCompletion?: () => Promise<void>;
}

const templates: Array<{ id: ScaffoldTemplate; name: string; detail: string; isNew?: boolean }> = [
  { id: 'empty', name: 'Empty', detail: 'Blank git repo' },
  { id: 'nextjs', name: 'Next.js', detail: 'TypeScript, Tailwind, App Router. Requires Node.js 20.9+' },
  { id: 'fastapi', name: 'FastAPI server', detail: 'Python API. Requires Python 3.10+', isNew: true },
];

export function QuickStartModal({ open, defaultParent, onClose, onBrowse, onStartCreate, onCompleted, completionOperation, onCancelCompletion }: QuickStartModalProps): React.JSX.Element {
  const [name, setName] = useState('');
  const [parent, setParent] = useState(defaultParent);
  const [template, setTemplate] = useState<ScaffoldTemplate>('empty');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  const [requiredRuntime, setRequiredRuntime] = useState<'node' | 'python' | null>(null);
  const [runtimeInstaller, setRuntimeInstaller] = useState<'homebrew' | 'winget' | null>(null);
  const [transcript, setTranscript] = useState<string[]>([]);
  const operation = useManagedOperation<Repository>((terminal) => {
    if (terminal.state === 'succeeded' && terminal.result) {
      setName('');
      setTemplate('empty');
      setFinalizing(true);
      setCompletionError(null);
      void onCompleted(terminal.result)
        .then(onClose)
        .catch((reason: unknown) => {
          const message = reason instanceof Error ? reason.message : String(reason);
          if (/cancel/i.test(message)) onClose();
          else setCompletionError(errorMessage(reason, 'Could not create the repository. Please try again.'));
        })
        .finally(() => setFinalizing(false));
    } else if (terminal.state === 'cancelled') {
      onClose();
    } else {
      setCompletionError(errorMessage(terminal.terminalError, 'Could not create the repository. Please try again.'));
    }
  });

  const installOperation = useManagedOperation<unknown>((terminal) => {
    if (terminal.state === 'succeeded') {
      setRequiredRuntime(null);
      void beginCreate();
    } else if (terminal.state !== 'cancelled') {
      setCompletionError(errorMessage(terminal.terminalError, 'Could not install the required runtime.'));
    }
  });

  const beginCreate = async (): Promise<void> => {
    setCompletionError(null);
    try {
      const requirements = await checkScaffoldRequirements(template);
      const missing = template === 'nextjs' && !requirements.nodeAvailable
        ? 'node'
        : template === 'fastapi' && !requirements.pythonAvailable
          ? 'python'
          : null;
      if (missing) {
        setRequiredRuntime(missing);
        setRuntimeInstaller(requirements.installer);
        return;
      }
      await operation.start(() => onStartCreate(name.trim(), parent.trim(), template));
    } catch (reason) {
      setCompletionError(errorMessage(reason, 'Could not check repository requirements.'));
    }
  };

  useEffect(() => {
    if (open && !parent) setParent(defaultParent);
    if (!open) { setConfirmCancel(false); setRequiredRuntime(null); setRuntimeInstaller(null); setTranscript([]); operation.reset(); installOperation.reset(); }
  }, [defaultParent, open, parent, operation.reset]);

  const requestClose = (): void => {
    if (operation.isActive || finalizing) setConfirmCancel(true);
    else onClose();
  };
  const active = operation.isActive || installOperation.isActive || finalizing;
  const visibleOperation = completionOperation ?? installOperation.snapshot ?? operation.snapshot;
  useEffect(() => {
    const message = visibleOperation?.message;
    if (!message) return;
    setTranscript((current) => current.at(-1) === message ? current : [...current, message].slice(-24));
  }, [visibleOperation?.message]);
  const cancelling = visibleOperation?.state === 'cancelling';
  const cancelActive = (): void => {
    if (finalizing && onCancelCompletion) void onCancelCompletion();
    else if (installOperation.isActive) void installOperation.cancel();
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
          cancelCopy="Exec will stop the setup tool and remove the incomplete folder. Nothing will continue in the background."
          transcript={transcript}
        />
      )}

      {/* Full form — hidden while operation is running */}
      <Modal
        open={open && !active}
        title="Create Project"
        subtitle="Create a local folder, Git repository, and first thread."
        onClose={requestClose}
        onSubmit={() => void beginCreate()}
        footer={
          <HStack hAlign="end">
            <Button type="submit" label="Create" variant="primary" isDisabled={!name.trim() || !parent.trim()}>Create  ⌘⏎</Button>
          </HStack>
        }
      >
        <VStack gap={4}>
          {(completionError || operation.startError || installOperation.startError) && <div role="alert" className="rounded-sm border border-destructive/30 px-3 py-2 text-[12px] text-foreground">{completionError ?? operation.startError ?? installOperation.startError}</div>}
          {requiredRuntime && (
            <div role="alert" className="rounded-sm border border-border-strong bg-muted px-3 py-3 text-[12px] text-foreground">
              <p className="font-medium">{requiredRuntime === 'node' ? 'Node.js is required for Next.js.' : 'Python is required for FastAPI.'}</p>
              <p className="mt-1 text-muted-foreground">Install it now to continue, or cancel without creating any repository files.</p>
              <div className="mt-3 flex justify-end gap-2">
                <Button label="No, cancel" variant="secondary" size="sm" onClick={onClose} />
                <Button label="Download installer" variant="secondary" size="sm" onClick={() => void openExternalUrl(requiredRuntime === 'node' ? 'https://nodejs.org/en/download' : 'https://www.python.org/downloads/')} />
                <Button label={runtimeInstaller ? `Yes, install with ${runtimeInstaller === 'winget' ? 'Winget' : 'Homebrew'}` : 'Yes, open installer'} variant="primary" size="sm" onClick={() => {
                  if (runtimeInstaller) void installOperation.start(() => startInstallScaffoldRequirement(requiredRuntime, runtimeInstaller));
                  else void openExternalUrl(requiredRuntime === 'node' ? 'https://nodejs.org/en/download' : 'https://www.python.org/downloads/');
                }} />
              </div>
            </div>
          )}
          <TextInput
            label="Repository name" value={name}
            onChange={(value) => setName(value.toLowerCase())}
            description={name.trim() ? `Creates folder and Git repository ${name.trim()}` : 'Creates a new folder and Git repository'}
            placeholder="my-app" hasAutoFocus isRequired
          />
          <HStack gap={2} vAlign="end">
            <div className="min-w-0 flex-1"><TextInput label="Parent folder" value={parent} onChange={setParent} placeholder="/Users/me/exec/repositories" description="You can choose another folder." isRequired /></div>
            <Button label="Browse" variant="secondary" onClick={() => void onBrowse().then((value) => value && setParent(value))} />
          </HStack>
          <fieldset>
            <legend className="mb-2 text-[13px] font-medium text-foreground">Template</legend>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label="Repository template">
              {templates.map((item) => {
                const selected = template === item.id;
                return (
                  <button key={item.id} type="button" role="radio" aria-checked={selected} onClick={() => setTemplate(item.id)} className={`flex flex-col items-start rounded-card border px-3 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) focus-visible:border-foreground/40 ${selected ? 'border-foreground/40 bg-muted' : 'border-border hover:border-foreground/20 hover:bg-muted/40'}`}>
                    <span className="flex w-full items-center justify-between gap-2"><strong className="text-[13px] font-medium text-foreground">{item.name}</strong>{item.isNew && <Badge label="NEW" variant="orange" />}</span>
                    <span className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{item.detail}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        </VStack>
      </Modal>
    </>
  );
}
