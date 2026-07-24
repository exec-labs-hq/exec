import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Modal } from './Modal.js';
import { WORK_PROJECT_SUGGESTIONS } from '../work-model.js';

interface WorkCreateProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (input: { name: string; category: string }) => void;
}

export function WorkCreateProjectModal({
  open,
  onClose,
  onCreate,
}: WorkCreateProjectModalProps): React.JSX.Element {
  const [name, setName] = useState('New Project');
  const [selectedCategory, setSelectedCategory] = useState('');

  useEffect(() => {
    if (!open) return;
    setName('New Project');
    setSelectedCategory('');
  }, [open]);

  const canCreate = name.trim().length > 0;

  const submit = (): void => {
    if (!canCreate) return;
    onCreate({
      name: name.trim(),
      category: selectedCategory || 'Project',
    });
  };

  return (
    <Modal
      open={open}
      title="Create a new project"
      subtitle="Use projects to organize tasks."
      width={640}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <div className="flex w-full items-center justify-between">
          <Button label="Cancel" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" label="Create" variant="primary" isDisabled={!canCreate}>Create</Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5 py-1">
        <TextInput
          label="Project name"
          value={name}
          onChange={setName}
          placeholder="New Project"
          hasAutoFocus
          isRequired
        />

        <section aria-labelledby="work-project-suggestions">
          <h3 id="work-project-suggestions" className="mb-2 text-[13px] font-medium text-muted-foreground">
            Suggestions
          </h3>
          <div className="flex flex-wrap gap-2.5" role="listbox" aria-label="Project suggestions">
            {WORK_PROJECT_SUGGESTIONS.map((item) => {
              const selected = selectedCategory === item.label;
              return (
                <button
                  key={item.label}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => setSelectedCategory(selected ? '' : item.label)}
                  className={
                    'flex h-8 items-center gap-2 rounded-lg px-3 text-[12.5px] font-medium outline-none transition-[background,color,box-shadow] duration-(--duration-fast) ' +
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
