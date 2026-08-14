import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Modal } from './Modal.js';
import { WORK_REPOSITORY_SUGGESTIONS } from '../work-model.js';

interface WorkCreateRepositoryModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (input: { name: string; category: string }) => Promise<void>;
}

export function WorkCreateRepositoryModal({
  open,
  onClose,
  onCreate,
}: WorkCreateRepositoryModalProps): React.JSX.Element {
  const [name, setName] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName('');
    setSelectedCategory('');
    setSubmitting(false);
  }, [open]);

  const canCreate = name.trim().length > 0;

  const submit = async (): Promise<void> => {
    if (!canCreate || submitting) return;
    setSubmitting(true);
    try {
      await onCreate({
        name: name.trim(),
        category: selectedCategory || 'General',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Create a project"
      subtitle="Keep related tasks, instructions, and context together."
      width={640}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <div className="flex w-full items-center justify-between">
          <Button label="Cancel" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" label="Create project" variant="primary" isDisabled={!canCreate || submitting} isLoading={submitting}>Create project</Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5 py-1">
        <TextInput
          label="Project name"
          value={name}
          onChange={setName}
          placeholder="Quarterly planning"
          hasAutoFocus
          isRequired
        />

        <section aria-labelledby="work-project-suggestions">
          <h3 id="work-project-suggestions" className="mb-2 text-[13px] font-medium text-muted-foreground">
            Suggestions
          </h3>
          <div className="flex flex-wrap gap-2.5" role="listbox" aria-label="Project category suggestions">
            {WORK_REPOSITORY_SUGGESTIONS.map((item) => {
              const selected = selectedCategory === item.label;
              return (
                <button
                  key={item.label}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => setSelectedCategory(selected ? '' : item.label)}
                  className={
                    'flex h-8 items-center gap-2 rounded-sm px-3 text-[12.5px] font-medium outline-none transition-[background,color,box-shadow] duration-(--duration-fast) ' +
                    (selected
                      ? 'bg-accent text-foreground shadow-[0_0_0_1px_color-mix(in_srgb,var(--foreground)_18%,transparent)]'
                      : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70')
                  }
                >
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        <div className="h-px bg-border" />
      </div>
    </Modal>
  );
}
