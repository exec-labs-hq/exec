import { useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';

import { checkScaffoldRequirements, startInstallScaffoldRequirement } from '../../../platform/tauri/projects/starts.js';
import { openExternalUrl } from '../../../platform/tauri/window.js';
import type { ScaffoldTemplate } from '../../../entities/workspace/model/scaffold.js';
import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { errorMessage, type OperationSnapshot } from '../../../platform/tauri/operations.js';
import { useManagedOperation } from '../hooks/use-managed-operation.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';
import { showErrorToast } from '../../../components/toast.js';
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
      setName(''); setTemplate('empty'); setFinalizing(true); setCompletionError(null);
      void onCompleted(terminal.result).then(onClose).catch((reason: unknown) => {
        if (isCancelledReason(reason)) onClose();
        else setCompletionError(errorMessage(reason, 'Could not create the repository. Please try again.'));
      }).finally(() => setFinalizing(false));
    } else if (terminal.state === 'cancelled') onClose();
    else setCompletionError(errorMessage(terminal.terminalError, 'Could not create the repository. Please try again.'));
  });

  const beginCreate = async (): Promise<void> => {
    setCompletionError(null);
    try {
      const requirements = await checkScaffoldRequirements(template);
      const missing = template === 'nextjs' && !requirements.nodeAvailable ? 'node' : template === 'fastapi' && !requirements.pythonAvailable ? 'python' : null;
      if (missing) { setRequiredRuntime(missing); setRuntimeInstaller(requirements.installer); return; }
      await operation.start(() => onStartCreate(name.trim(), parent.trim(), template));
    } catch (reason) { setCompletionError(errorMessage(reason, 'Could not check repository requirements.')); }
  };
  const installOperation = useManagedOperation<unknown>((terminal) => {
    if (terminal.state === 'succeeded') { setRequiredRuntime(null); void beginCreate(); }
    else if (terminal.state !== 'cancelled') setCompletionError(errorMessage(terminal.terminalError, 'Could not install the required runtime.'));
  });

  useEffect(() => {
    if (open && !parent) setParent(defaultParent);
    if (!open) { setConfirmCancel(false); setCompletionError(null); setRequiredRuntime(null); setRuntimeInstaller(null); setTranscript([]); operation.reset(); installOperation.reset(); }
  }, [defaultParent, open, parent, operation.reset, installOperation.reset]);
  const requestClose = (): void => { if (operation.isActive || finalizing) setConfirmCancel(true); else onClose(); };
  const active = operation.isActive || installOperation.isActive || finalizing;
  const visibleOperation = completionOperation ?? installOperation.snapshot ?? operation.snapshot;
  useEffect(() => {
    const message = visibleOperation?.message;
    if (!message) return;
    setTranscript((current) => current.at(-1) === message ? current : [...current, message].slice(-24));
  }, [visibleOperation?.message]);
  const cancelling = visibleOperation?.state === 'cancelling';
  const cancelActive = (): void => { if (finalizing && onCancelCompletion) void onCancelCompletion(); else if (installOperation.isActive) void installOperation.cancel(); else void operation.cancel(); };

  const openInstallerPage = (runtime: 'node' | 'python'): void => {
    const installerUrl = runtime === 'node' ? 'https://nodejs.org/en/download' : 'https://www.python.org/downloads/';
    void openExternalUrl(installerUrl).catch(() => {
      showErrorToast("Couldn't open installer page. Try again.", 'project:installer-url');
    });
  };

  return <>
    {visibleOperation && <ProgressModal open={open && active} operation={visibleOperation} onCancel={confirmCancel ? cancelActive : () => setConfirmCancel(true)} cancelling={cancelling} confirmCancel={confirmCancel} onDismissConfirm={() => setConfirmCancel(false)} cancelCopy="Exec will stop the setup tool and remove the incomplete folder. Nothing will continue in the background." transcript={transcript} />}
    <Modal open={open && !active} title="Create Project" subtitle="Create a local folder, Git repository, and first thread." onClose={requestClose} onSubmit={() => void beginCreate()} footer={<HStack hAlign="end"><Button type="submit" label="Create" variant="primary" isDisabled={!name.trim() || !parent.trim()}>Create  ⌘⏎</Button></HStack>}>
      <VStack gap={4}>
        {(completionError || operation.startError || installOperation.startError) && <ErrorNotice title={(completionError ?? operation.startError ?? installOperation.startError)!} onDismiss={() => { setCompletionError(null); operation.reset(); installOperation.reset(); }} />}
        {requiredRuntime && <div role="region" aria-label="Runtime installation required" className="rounded-sm border border-border-strong bg-muted px-3 py-3 text-[12px] text-foreground"><p className="font-medium">{requiredRuntime === 'node' ? 'Node.js is required for Next.js.' : 'Python is required for FastAPI.'}</p><p className="mt-1 text-muted-foreground">Install it now to continue, or cancel without creating any repository files.</p><div className="mt-3 flex justify-end gap-2"><Button label="No, cancel" variant="secondary" size="sm" onClick={onClose} /><Button label="Download installer" variant="secondary" size="sm" onClick={() => openInstallerPage(requiredRuntime)} /><Button label={runtimeInstaller ? `Yes, install with ${runtimeInstaller === 'winget' ? 'Winget' : 'Homebrew'}` : 'Yes, open installer'} variant="primary" size="sm" onClick={() => { if (runtimeInstaller) void installOperation.start(() => startInstallScaffoldRequirement(requiredRuntime, runtimeInstaller)); else openInstallerPage(requiredRuntime); }} /></div></div>}
        <TextInput label="Repository name" value={name} onChange={(value) => setName(value.toLowerCase())} description={name.trim() ? `Creates folder and Git repository ${name.trim()}` : 'Creates a new folder and Git repository'} placeholder="my-app" hasAutoFocus isRequired />
        <HStack gap={2} vAlign="end"><div className="min-w-0 flex-1"><TextInput label="Parent folder" value={parent} onChange={setParent} placeholder="/Users/me/exec/repositories" description="You can choose another folder." isRequired /></div><Button label="Browse" variant="secondary" onClick={() => void onBrowse().then((value) => value && setParent(value)).catch(() => { showErrorToast("Couldn't open folder picker. Try again.", 'project:picker'); })} /></HStack>
        <fieldset><legend className="mb-2 text-[13px] font-medium text-foreground">Template</legend><div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label="Repository template">{templates.map((item) => { const selected = template === item.id; return <button key={item.id} type="button" role="radio" aria-checked={selected} onClick={() => setTemplate(item.id)} className={`flex flex-col items-start rounded-card border px-3 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) ${selected ? 'border-foreground/40 bg-muted focus-visible:border-foreground/40' : 'interactive-card border-border'}`}><span className="flex w-full items-center justify-between gap-2"><strong className="text-[13px] font-medium text-foreground">{item.name}</strong>{item.isNew && <Badge label="NEW" variant="orange" />}</span><span className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{item.detail}</span></button>; })}</div></fieldset>
      </VStack>
    </Modal>
  </>;
}
