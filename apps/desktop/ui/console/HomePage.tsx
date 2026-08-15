/** Branded start canvas. The task composer remains available below it. */
import { Icon } from '@astryxdesign/core/Icon';
import type { ReactNode } from 'react';
import { FolderGlyph, GitHubGlyph, ScaffoldGlyph } from '../shared/icons.js';
import { ExecBrandHeader } from './ExecBrandHeader.js';
import type { Workspace } from './workspace-model.js';

interface HomePageProps {
  workspace: Workspace;
  composer: ReactNode;
  onOpenRepository: () => void;
  onOpenGitHub: () => void;
  onStartFromScratch: () => void;
  onOpenProfile: () => void;
  onOpenRecentRepository: (id: string) => void;
}

export function HomePage({
  workspace,
  composer,
  onOpenRepository,
  onOpenGitHub,
  onStartFromScratch,
  onOpenProfile,
  onOpenRecentRepository,
}: HomePageProps): React.JSX.Element {
  const actions = [
    { title: 'Start from scratch', detail: 'New repository', icon: ScaffoldGlyph, action: onStartFromScratch, primary: false },
    { title: 'Clone from GitHub', detail: 'From GitHub', icon: GitHubGlyph, action: onOpenGitHub, primary: false },
    { title: 'Open Repository', detail: 'Local folder', icon: FolderGlyph, action: onOpenRepository, primary: false },
  ];
  const recent = [...workspace.repositories].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6);

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[720px] flex-col justify-center px-6 py-10 sm:px-10">
      <ExecBrandHeader className="mb-6" onOpenProfile={onOpenProfile} />

      <div className="mb-7">
        {composer}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        {actions.map((action) => (
          <button
            type="button"
            key={action.title}
            onClick={action.action}
            className={`group flex min-h-[96px] flex-col justify-between rounded-card border p-4 text-left shadow-inset-hairline transition-[border-color,background,transform,box-shadow] duration-(--duration-fast) hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 ${
              action.primary
                ? 'border-primary/30 bg-primary/[0.08] hover:border-primary/50 hover:bg-primary/[0.12]'
                : 'border-border bg-home-card hover:border-border-strong hover:bg-home-card-hover'
            }`}
          >
            <span
              className={`transition-colors duration-(--duration-fast) ${
                action.primary ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground'
              }`}
            >
              <Icon icon={action.icon} size="sm" color="inherit" />
            </span>
            <span>
              <span className="block text-[13px] font-medium text-foreground">{action.title}</span>
              <span className="mt-0.5 block text-[10.5px] text-muted-foreground">{action.detail}</span>
            </span>
          </button>
        ))}
      </div>

      <section className="mt-9" aria-labelledby="recent-repositories-heading">
        <div className="mb-2.5 flex items-center text-[11.5px] text-muted-foreground">
          <h2 id="recent-repositories-heading" className="font-normal">Recent repositories</h2>
          {recent.length > 0 && <span className="ml-auto">View all ({workspace.repositories.length})</span>}
        </div>
        {recent.length === 0 ? (
          <div className="border-t border-border py-3 text-[12px] text-muted-foreground">
            Repositories you open will appear here.
          </div>
        ) : (
          <div className="flex flex-col border-t border-border pt-1">
            {recent.map((repository) => (
              <button
                type="button"
                key={repository.id}
                onClick={() => onOpenRecentRepository(repository.id)}
                className="group -mx-2 flex items-center rounded-sm px-2 py-2 text-left text-[12.5px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                <span className="min-w-0 flex-1 truncate">{repository.name}</span>
                <span className="ml-6 max-w-[45%] shrink-0 truncate text-[11.5px] text-muted-foreground">
                  {repository.path}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
