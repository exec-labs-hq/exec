import { useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { ScaffoldTemplate } from '../../shared/ipc.js';
import { Modal } from './Modal.js';

interface QuickStartModalProps {
  open: boolean;
  defaultParent: string;
  onClose: () => void;
  onBrowse: () => Promise<string | null>;
  onCreate: (name: string, parent: string, template: ScaffoldTemplate) => Promise<void>;
}

const templates: Array<{
  id: ScaffoldTemplate;
  name: string;
  detail: string;
  isNew?: boolean;
}> = [
  { id: 'empty', name: 'Empty', detail: 'Blank git repo' },
  { id: 'nextjs', name: 'Next.js', detail: 'TypeScript, Tailwind, App Router' },
  { id: 'fastapi', name: 'FastAPI server', detail: 'Python API', isNew: true },
];

export function QuickStartModal({
  open,
  defaultParent,
  onClose,
  onBrowse,
  onCreate,
}: QuickStartModalProps): React.JSX.Element {
  const [name, setName] = useState('');
  const [parent, setParent] = useState(defaultParent);
  const [template, setTemplate] = useState<ScaffoldTemplate>('empty');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && !parent) setParent(defaultParent);
  }, [defaultParent, open, parent]);

  const submit = async (): Promise<void> => {
    if (!name.trim() || !parent.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(name.trim(), parent.trim(), template);
      setName('');
      setTemplate('empty');
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Create project"
      subtitle="Create a local folder, git repo, and first thread."
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={busy}
      footer={
        <HStack hAlign="end">
          <Button
            type="submit"
            label={busy ? 'Creating…' : 'Create'}
            variant="primary"
            isLoading={busy}
            isDisabled={!name.trim() || !parent.trim()}
          >
            {busy ? 'Creating…' : 'Create  ⌘⏎'}
          </Button>
        </HStack>
      }
    >
      <VStack gap={4}>
        <TextInput
          label="Project name"
          value={name}
          onChange={(value) => {
            setName(value);
            setError(null);
          }}
          description={name.trim() ? `Creates folder and repo ${name.trim()}` : 'Creates a new folder and git repo'}
          placeholder="my-app"
          hasAutoFocus
          isRequired
          status={error ? { type: 'error', message: error } : undefined}
        />

        <HStack gap={2} vAlign="end">
          <div className="min-w-0 flex-1">
            <TextInput
              label="Parent folder"
              value={parent}
              onChange={setParent}
              placeholder="/Users/me/code"
              isRequired
            />
          </div>
          <Button
            label="Browse"
            variant="secondary"
            onClick={() => void onBrowse().then((value) => value && setParent(value))}
          />
        </HStack>

        <fieldset>
          <legend className="mb-2 text-[13px] font-medium text-foreground">Template</legend>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label="Project template">
            {templates.map((item) => {
              const selected = template === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setTemplate(item.id)}
                  className={`flex flex-col items-start rounded-lg border px-3 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) focus-visible:border-foreground/40 ${
                    selected
                      ? 'border-foreground/40 bg-muted'
                      : 'border-border hover:border-foreground/20 hover:bg-muted/40'
                  }`}
                >
                  <span className="flex w-full items-center justify-between gap-2">
                    <strong className="text-[13px] font-medium text-foreground">{item.name}</strong>
                    {item.isNew && <Badge label="NEW" variant="orange" />}
                  </span>
                  <span className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{item.detail}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      </VStack>
    </Modal>
  );
}
