import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ContextGlyph, DatabaseGlyph, ToolGlyph } from '../shared/icons.js';
import { ExecBrandHeader } from './ExecBrandHeader.js';
import { ExecPromptBox } from './ExecPromptBox.js';
import type { WorkRepository } from './work-model.js';

interface WorkHomePageProps {
  repositories: WorkRepository[];
  onOpenProfile: () => void;
  onCreateRepository: () => void;
  onSubmitPrompt: (text: string, repositoryId: string | null) => void | Promise<void>;
}

const QUICK_PROMPTS = [
  { icon: ToolGlyph, text: 'Setup and discover what Work can do' },
  { icon: DatabaseGlyph, text: 'Deep research on the latest AI news' },
  { icon: ContextGlyph, text: 'Connect your apps for better answers' },
];

export function WorkHomePage({ repositories, onOpenProfile, onCreateRepository, onSubmitPrompt }: WorkHomePageProps): React.JSX.Element {
  const [selectedRepositoryId, setSelectedRepositoryId] = useState<string | null>(null);

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[720px] flex-col justify-center px-6 py-10 sm:px-10">
      <ExecBrandHeader className="mb-6" onOpenProfile={onOpenProfile} />

      <ExecPromptBox
        onSubmit={(text) => onSubmitPrompt(text, selectedRepositoryId)}
        modeLabel="Sonnet 5 Extra"
        placeholder="How can I help you today?"
        layout="home"
        repositoryOptions={repositories.map((repository) => ({ id: repository.id, name: repository.name }))}
        selectedRepositoryId={selectedRepositoryId}
        onRepositoryChange={setSelectedRepositoryId}
        onCreateRepository={onCreateRepository}
      />

      <section className="mt-6" aria-labelledby="work-suggestions-heading">
        <div className="mb-2.5 flex items-center text-[11.5px] text-muted-foreground">
          <h2 id="work-suggestions-heading" className="font-normal">Suggested for you</h2>
          <button type="button" className="ml-auto transition-colors hover:text-foreground">Discover more</button>
        </div>
        <div className="flex flex-col gap-1">
          {QUICK_PROMPTS.map((prompt) => (
            <button
              key={prompt.text}
              type="button"
              onClick={() => void onSubmitPrompt(prompt.text, selectedRepositoryId)}
              className="group flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <span className="text-muted-foreground transition-colors group-hover:text-foreground">
                <Icon icon={prompt.icon} size="xsm" color="inherit" />
              </span>
              <span>{prompt.text}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
