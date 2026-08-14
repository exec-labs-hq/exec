import type { ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { FolderGlyph, NewGlyph } from '../shared/icons.js';
import { ExecBrandHeader } from './ExecBrandHeader.js';
import type { WorkRepository } from './work-model.js';

interface WorkHomePageProps {
  projects: WorkRepository[];
  selectedProjectId: string | null;
  onProjectChange: (projectId: string | null) => void;
  onOpenProfile: () => void;
  onCreateProject: () => void;
  composer: ReactNode;
}

export function WorkHomePage({
  projects,
  selectedProjectId,
  onProjectChange,
  onOpenProfile,
  onCreateProject,
  composer,
}: WorkHomePageProps): React.JSX.Element {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col justify-center px-6 py-10 sm:px-10">
      <ExecBrandHeader className="mb-6" onOpenProfile={onOpenProfile} />

      <div className="mb-2 flex items-center gap-2">
        <label className="flex h-8 min-w-0 items-center gap-2 rounded-sm border border-border bg-muted/55 px-2.5 text-[12px] text-muted-foreground">
          <Icon icon={FolderGlyph} size="xsm" color="inherit" />
          <span className="sr-only">Project</span>
          <select
            value={selectedProjectId ?? ''}
            onChange={(event) => onProjectChange(event.target.value || null)}
            className="min-w-0 max-w-[220px] bg-transparent text-foreground outline-none"
          >
            <option value="">No project</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={onCreateProject}
          className="flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={NewGlyph} size="xsm" color="inherit" />
          New project
        </button>
      </div>

      {composer}
      <p className="mt-3 text-center text-[11.5px] text-muted-foreground">
        Choose a project to include its saved instructions and context, or start a standalone task.
      </p>
    </div>
  );
}
