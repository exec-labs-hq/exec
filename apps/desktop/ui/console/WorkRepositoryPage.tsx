import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { FileGlyph, FolderGlyph, NewGlyph } from '../shared/icons.js';
import { ExecPromptBox } from './ExecPromptBox.js';
import { Modal } from './modals/Modal.js';
import type { WorkMessage, WorkRepository } from './work-model.js';

interface WorkRepositoryPageProps {
  repository: WorkRepository | null;
  taskTitle?: string | null;
  messages: WorkMessage[];
  onSubmitPrompt: (text: string) => void | Promise<void>;
}

function relativeAge(timestamp: number): string {
  const days = Math.max(1, Math.round((Date.now() - timestamp) / (24 * 60 * 60 * 1000)));
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export function WorkRepositoryPage({ repository, taskTitle, messages, onSubmitPrompt }: WorkRepositoryPageProps): React.JSX.Element {
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [instructions, setInstructions] = useState('');
  const repositoryName = repository?.name ?? taskTitle ?? 'this repository';
  const conversations = messages.length > 0
    ? messages.filter((message) => message.role === 'user')
    : [];
  const fallbackConversations = [
    { id: 'fallback-1', content: 'Navigating AI Assistance', createdAt: Date.now() - 2 * 24 * 60 * 60 * 1000 },
    { id: 'fallback-2', content: 'AI Voice Agents Market', createdAt: Date.now() - 8 * 24 * 60 * 60 * 1000 },
  ];
  const rows = conversations.length > 0 ? conversations : fallbackConversations;

  return (
    <>
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_312px] bg-background">
      <section className="relative min-h-0 overflow-hidden">
        <div className="h-full min-h-0 overflow-y-auto px-8 pb-32 pt-8">
          <header className="mb-10 flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground shadow-inset-hairline">
              <Icon icon={FolderGlyph} size="sm" color="inherit" />
            </span>
            <h1 className="font-display text-[22px] font-semibold tracking-[-0.03em] text-foreground">
              {repositoryName}
            </h1>
          </header>

          <div className="flex max-w-[780px] flex-col">
            {rows.map((row, index) => (
              <button
                key={row.id}
                type="button"
                className="group border-b border-border py-3.5 text-left transition-colors duration-(--duration-fast) first:border-t-0 hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                <span className="block text-[15px] font-medium tracking-[-0.01em] text-foreground group-hover:text-primary">
                  {row.content}
                </span>
                <span className="mt-0.5 block text-[12.5px] text-muted-foreground">
                  {index === 0 && conversations.length > 0 ? 'Just now' : relativeAge(row.createdAt)}
                </span>
              </button>
            ))}
          </div>

          {messages.length > 1 && (
            <div className="mt-10 max-w-[780px] space-y-3">
              {messages.slice(-6).map((message) => (
                <div
                  key={message.id}
                  className={
                    'max-w-[78%] rounded-card px-3 py-2 text-[13px] leading-5 ' +
                    (message.role === 'user'
                      ? 'ml-auto bg-primary text-primary-foreground'
                      : 'bg-card text-foreground shadow-inset-hairline')
                  }
                >
                  {message.content}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-8 pb-4">
          <div className="pointer-events-auto max-w-[760px]">
            <ExecPromptBox layout="docked" modeLabel="Fast" onSubmit={onSubmitPrompt} />
          </div>
        </div>
      </section>

      <aside className="min-h-0 overflow-y-auto px-4 py-6">
        <div className="overflow-hidden rounded-card border border-border bg-card/30 shadow-inset-hairline">
          <section className="px-4 py-4">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-foreground">Instructions</h2>
                <p className="mt-1 text-[12.5px] leading-4 text-muted-foreground">
                  Tailor Exec Work responses for this repository.
                </p>
              </div>
              <button
                type="button"
                aria-label="Add instructions"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                onClick={() => setInstructionsOpen(true)}
              >
                <Icon icon={NewGlyph} size="sm" color="inherit" />
              </button>
            </div>
          </section>

          <section className="border-t border-border px-4 py-4">
            <div className="mb-4 flex items-center gap-3">
              <h2 className="min-w-0 flex-1 text-[14px] font-semibold tracking-[-0.01em] text-foreground">Context</h2>
              <button
                type="button"
                aria-label="Upload files"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                <Icon icon={NewGlyph} size="sm" color="inherit" />
              </button>
            </div>
            <button
              type="button"
              className="group flex min-h-[150px] w-full items-center justify-center rounded-card bg-secondary/70 px-5 text-center transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <span className="flex max-w-[210px] flex-col items-center text-[12.5px] leading-5 text-muted-foreground">
                <span className="mb-4 flex h-11 w-11 items-center justify-center rounded-card border border-border bg-card text-muted-foreground shadow-inset-hairline transition-colors group-hover:text-foreground">
                  <Icon icon={FileGlyph} size="lg" color="inherit" />
                </span>
                Add PDFs, documents, or other text to reference in this repository.
              </span>
            </button>
          </section>
        </div>
      </aside>
    </div>

      <Modal
        open={instructionsOpen}
        title="Set Exec Work repository instructions"
        subtitle={`Provide Exec Work with relevant instructions and information for tasks within ${repositoryName}.`}
        width={760}
        onClose={() => setInstructionsOpen(false)}
        onSubmit={() => setInstructionsOpen(false)}
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button label="Cancel" variant="secondary" onClick={() => setInstructionsOpen(false)}>Cancel</Button>
            <Button type="submit" label="Save instructions" variant="primary">Save instructions</Button>
          </div>
        }
      >
        <textarea
          data-autofocus="true"
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          placeholder="Think step by step for complex repository work. Use specific examples and call out assumptions."
          className="min-h-[320px] w-full resize-none rounded-card border border-border-strong bg-muted/40 px-4 py-3 text-[14px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/65 focus:border-foreground/20"
        />
      </Modal>
    </>
  );
}
