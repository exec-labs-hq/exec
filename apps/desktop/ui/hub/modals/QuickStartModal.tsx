import { useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { ScaffoldTemplate } from '../../shared/ipc.js';
import type { OperationSnapshot } from '../../shared/operations.js';
import { useManagedOperation } from '../../shared/react/use-managed-operation.js';
import type { Project } from '../workspace-model.js';
import { Modal } from './Modal.js';
import { OperationStatus } from './OperationStatus.js';

interface QuickStartModalProps {
  open: boolean;
  defaultParent: string;
  onClose: () => void;
  onBrowse: () => Promise<string | null>;
  onStartCreate: (name: string, parent: string, template: ScaffoldTemplate) => Promise<OperationSnapshot<Project>>;
  onCompleted: (project: Project) => Promise<void>;
  completionOperation?: OperationSnapshot | null;
  onCancelCompletion?: () => Promise<void>;
}

const templates: Array<{ id: ScaffoldTemplate; name: string; detail: string; isNew?: boolean }> = [
  { id: 'empty', name: 'Empty', detail: 'Blank git repo' },
  { id: 'nextjs', name: 'Next.js', detail: 'TypeScript, Tailwind, App Router' },
  { id: 'fastapi', name: 'FastAPI server', detail: 'Python API', isNew: true },
];

export function QuickStartModal({ open, defaultParent, onClose, onBrowse, onStartCreate, onCompleted, completionOperation, onCancelCompletion }: QuickStartModalProps): React.JSX.Element {
  const [name, setName] = useState('');
  const [parent, setParent] = useState(defaultParent);
  const [template, setTemplate] = useState<ScaffoldTemplate>('empty');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  const operation = useManagedOperation<Project>((terminal) => {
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
          else setCompletionError(message);
        })
        .finally(() => setFinalizing(false));
    } else if (terminal.state === 'cancelled') onClose();
  });

  useEffect(() => {
    if (open && !parent) setParent(defaultParent);
    if (!open) { setConfirmCancel(false); operation.reset(); }
  }, [defaultParent, open, parent, operation.reset]);

  const requestClose = (): void => {
    if (operation.isActive || finalizing) setConfirmCancel(true);
    else onClose();
  };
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
      title="Create project"
      subtitle="Create a local folder, Git repo, and first thread."
      onClose={requestClose}
      onSubmit={() => void operation.start(() => onStartCreate(name.trim(), parent.trim(), template))}
      busy={active}
      footer={confirmCancel ? (
        <HStack gap={2} hAlign="end">
          <Button label="Keep running" variant="secondary" isDisabled={cancelling} onClick={() => setConfirmCancel(false)} />
          <Button label={cancelling ? 'Stopping…' : 'Cancel and close'} variant="destructive" isLoading={cancelling} isDisabled={cancelling} onClick={cancelActive} />
        </HStack>
      ) : active ? (
        <HStack hAlign="end"><Button label="Cancel and close" variant="secondary" onClick={() => setConfirmCancel(true)} /></HStack>
      ) : (
        <HStack hAlign="end">
          <Button type="submit" label="Create" variant="primary" isDisabled={!name.trim() || !parent.trim()}>Create  ⌘⏎</Button>
        </HStack>
      )}
    >
      <VStack gap={4}>
        {confirmCancel && (
          <div role="alertdialog" aria-label="Cancel project creation?" className="rounded-lg border border-border bg-muted/40 px-3 py-3 text-[12px] text-foreground">
            <strong className="block font-medium">Cancel project creation?</strong>
            <span className="mt-1 block text-muted-foreground">Vox will stop the setup tool and remove the incomplete folder. Nothing will continue in the background.</span>
          </div>
        )}
        {visibleOperation && <OperationStatus operation={visibleOperation} />}
        {completionError && <div role="alert" className="rounded-md border border-destructive/30 px-3 py-2 text-[12px] text-foreground">{completionError}</div>}
        {!active && operation.snapshot?.state !== 'succeeded' && (
          <>
            <TextInput
              label="Project name" value={name}
              onChange={(value) => setName(value)}
              description={name.trim() ? `Creates folder and repo ${name.trim()}` : 'Creates a new folder and Git repo'}
              placeholder="my-app" hasAutoFocus isRequired
              status={operation.startError ? { type: 'error', message: operation.startError } : undefined}
            />
            <HStack gap={2} vAlign="end">
              <div className="min-w-0 flex-1"><TextInput label="Parent folder" value={parent} onChange={setParent} placeholder="/Users/me/code" isRequired /></div>
              <Button label="Browse" variant="secondary" onClick={() => void onBrowse().then((value) => value && setParent(value))} />
            </HStack>
            <fieldset>
              <legend className="mb-2 text-[13px] font-medium text-foreground">Template</legend>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label="Project template">
                {templates.map((item) => {
                  const selected = template === item.id;
                  return (
                    <button key={item.id} type="button" role="radio" aria-checked={selected} onClick={() => setTemplate(item.id)} className={`flex flex-col items-start rounded-lg border px-3 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) focus-visible:border-foreground/40 ${selected ? 'border-foreground/40 bg-muted' : 'border-border hover:border-foreground/20 hover:bg-muted/40'}`}>
                      <span className="flex w-full items-center justify-between gap-2"><strong className="text-[13px] font-medium text-foreground">{item.name}</strong>{item.isNew && <Badge label="NEW" variant="orange" />}</span>
                      <span className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{item.detail}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          </>
        )}
      </VStack>
    </Modal>
  );
}
