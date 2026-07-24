import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ContextGlyph, DatabaseGlyph, ToolGlyph } from '../shared/icons.js';
import { ExecBrandHeader } from './ExecBrandHeader.js';
import { ExecPromptBox } from './ExecPromptBox.js';
import type { WorkProject } from './work-model.js';

interface WorkHomePageProps {
  projects: WorkProject[];
  onOpenProfile: () => void;
  onCreateProject: () => void;
  onSubmitPrompt: (text: string, projectId: string | null) => void | Promise<void>;
}

const QUICK_PROMPTS = [
  { icon: ToolGlyph, text: 'Setup and discover what Work can do' },
  { icon: DatabaseGlyph, text: 'Deep research on the latest AI news' },
  { icon: ContextGlyph, text: 'Connect your apps for better answers' },
];

export function WorkHomePage({ projects, onOpenProfile, onCreateProject, onSubmitPrompt }: WorkHomePageProps): React.JSX.Element {
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[720px] flex-col justify-center px-6 py-10 sm:px-10">
      <ExecBrandHeader className="mb-6" onOpenProfile={onOpenProfile} />

      <ExecPromptBox
        onSubmit={(text) => onSubmitPrompt(text, selectedProjectId)}
        modeLabel="Sonnet 5 Extra"
        placeholder="How can I help you today?"
        layout="home"
        projectOptions={projects.map((project) => ({ id: project.id, name: project.name }))}
        selectedProjectId={selectedProjectId}
        onProjectChange={setSelectedProjectId}
        onCreateProject={onCreateProject}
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
              onClick={() => void onSubmitPrompt(prompt.text, selectedProjectId)}
              className="group flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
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
