import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { FileGlyph, FolderGlyph, NewGlyph } from '../shared/icons.js';
import type { WorkProjectDetail } from '../shared/ipc.js';
import { Modal } from './modals/Modal.js';
import type { WorkRepository, WorkTask } from './work-model.js';

interface WorkRepositoryPageProps {
  project: WorkRepository;
  tasks: WorkTask[];
  detail: WorkProjectDetail | null;
  contextSupport: 'supported' | 'unsupported' | 'unselected';
  onOpenTask: (taskId: string) => void;
  onSaveInstructions: (instructions: string) => Promise<void>;
  onAddContext: () => Promise<void>;
  onRemoveContext: (contextId: string) => Promise<void>;
}

function relativeAge(timestampSeconds: number): string {
  const elapsed = Math.max(0, Math.floor(Date.now() / 1000) - timestampSeconds);
  if (elapsed < 60) return 'Just now';
  if (elapsed < 3_600) return `${Math.floor(elapsed / 60)}m ago`;
  if (elapsed < 86_400) return `${Math.floor(elapsed / 3_600)}h ago`;
  return `${Math.floor(elapsed / 86_400)}d ago`;
}

export function WorkRepositoryPage({
  project,
  tasks,
  detail,
  contextSupport,
  onOpenTask,
  onSaveInstructions,
  onAddContext,
  onRemoveContext,
}: WorkRepositoryPageProps): React.JSX.Element {
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [saving, setSaving] = useState(false);
  const [contextBusy, setContextBusy] = useState(false);

  useEffect(() => {
    if (!instructionsOpen) setInstructions(detail?.instructions ?? '');
  }, [detail?.instructions, instructionsOpen]);

  const saveInstructions = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    try {
      await onSaveInstructions(instructions);
      setInstructionsOpen(false);
    } catch {
      // The parent owns reviewed error copy; keep the modal and draft open.
    } finally {
      setSaving(false);
    }
  };

  const addContext = async (): Promise<void> => {
    if (contextBusy) return;
    setContextBusy(true);
    try {
      await onAddContext();
    } finally {
      setContextBusy(false);
    }
  };

  const supportCopy = contextSupport === 'supported'
    ? 'The selected agent can use this saved project context.'
    : contextSupport === 'unsupported'
      ? 'The selected agent has not been verified to use saved project context.'
      : 'Choose an agent below to check saved-context support.';

  return (
    <>
      <div className="grid h-full min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-h-0 overflow-y-auto px-8 pb-32 pt-8">
          <div className="mx-auto w-full max-w-[780px]">
            <header className="mb-10 flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground shadow-inset-hairline">
                <Icon icon={FolderGlyph} size="sm" color="inherit" />
              </span>
              <div className="min-w-0">
                <h1 className="truncate font-display text-[22px] font-semibold tracking-[-0.03em] text-foreground">
                  {project.name}
                </h1>
                <p className="mt-0.5 text-[12px] text-muted-foreground">{project.category}</p>
              </div>
            </header>

            <section aria-labelledby="recent-project-tasks">
              <h2 id="recent-project-tasks" className="mb-2 text-[12px] font-medium text-muted-foreground">
                Recent tasks
              </h2>
              {tasks.length === 0 ? (
                <p className="border-t border-border py-4 text-[13px] text-muted-foreground">
                  Start a task below. Its conversation will appear here.
                </p>
              ) : (
                <div className="border-t border-border">
                  {tasks.map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => onOpenTask(task.id)}
                      className="group flex w-full items-center gap-3 border-b border-border py-3 text-left transition-colors duration-(--duration-fast) hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                    >
                      <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-foreground">
                        {task.title}
                      </span>
                      <span className="shrink-0 text-[11.5px] text-muted-foreground">
                        {relativeAge(task.updatedAt)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>

      <aside className="min-h-0 overflow-y-auto border-t border-border px-4 py-6 lg:border-l lg:border-t-0">
        <section className="border-b border-border pb-5">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-[13px] font-semibold text-foreground">Instructions</h2>
              <p className="mt-1 line-clamp-3 text-[12px] leading-4 text-muted-foreground">
                {detail?.instructions || 'Add guidance that applies to every task in this project.'}
              </p>
            </div>
            <button
              type="button"
              aria-label="Edit project instructions"
              disabled={!detail}
              onClick={() => setInstructionsOpen(true)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <Icon icon={NewGlyph} size="xsm" color="inherit" />
            </button>
          </div>
        </section>

        <section className="pt-5">
          <div className="mb-3 flex items-center gap-2">
            <h2 className="min-w-0 flex-1 text-[13px] font-semibold text-foreground">Context</h2>
            <button
              type="button"
              aria-label="Add project context"
              disabled={!detail || contextBusy}
              onClick={() => void addContext()}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <Icon icon={NewGlyph} size="xsm" color="inherit" />
            </button>
          </div>
          <p className="mb-3 text-[11.5px] leading-4 text-muted-foreground">{supportCopy}</p>
          {detail?.contextItems.length ? (
            <div className="flex flex-col border-t border-border">
              {detail.contextItems.map((item) => (
                <div key={item.id} className="group flex min-w-0 items-center gap-2 border-b border-border py-2">
                  <Icon icon={FileGlyph} size="xsm" color="secondary" />
                  <span className="min-w-0 flex-1 truncate text-[12px] text-foreground" title={item.displayName}>
                    {item.displayName}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.displayName}`}
                    onClick={() => {
                      if (window.confirm(`Remove “${item.displayName}” from this project?`)) {
                        void onRemoveContext(item.id);
                      }
                    }}
                    className="rounded-sm px-1.5 py-1 text-[11px] text-muted-foreground opacity-0 transition-[color,opacity] hover:text-danger group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="border-t border-border py-3 text-[12px] text-muted-foreground">
              No saved files yet.
            </p>
          )}
          {contextBusy && <p className="mt-2 text-[11.5px] text-muted-foreground" role="status">Adding context...</p>}
        </section>
        </aside>
      </div>

      <Modal
        open={instructionsOpen}
        title="Project instructions"
        subtitle={`Set guidance for tasks in ${project.name}.`}
        width={680}
        onClose={() => setInstructionsOpen(false)}
        onSubmit={() => void saveInstructions()}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button label="Cancel" variant="secondary" onClick={() => setInstructionsOpen(false)}>Cancel</Button>
            <Button type="submit" label="Save instructions" variant="primary" isDisabled={saving} isLoading={saving}>Save</Button>
          </div>
        }
      >
        <textarea
          data-autofocus="true"
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          placeholder="Describe goals, preferences, constraints, or terms this project should follow."
          className="min-h-[260px] w-full resize-none rounded-card border border-border-strong bg-muted/40 px-4 py-3 text-[13px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/65 focus:border-foreground/20"
        />
      </Modal>
    </>
  );
}
