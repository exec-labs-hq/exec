/** Branded start canvas. The task composer remains available below it. */
import { Icon } from '@astryxdesign/core/Icon';
import execWordmarkBlack from '../../src-tauri/icons/text-only-black/exec-text-only-black-128x128.png';
import execWordmarkWhite from '../../src-tauri/icons/text-only-white/exec-text-only-white-128x128.png';
import { FolderGlyph, GitHubGlyph, ScaffoldGlyph } from '../shared/icons.js';
import type { Workspace } from './workspace-model.js';

interface HomePageProps {
  workspace: Workspace;
  onOpenProject: () => void;
  onOpenGitHub: () => void;
  onStartFromScratch: () => void;
  onOpenProfile: () => void;
  onOpenThread: (id: string) => void;
}

export function HomePage({
  workspace,
  onOpenProject,
  onOpenGitHub,
  onStartFromScratch,
  onOpenProfile,
  onOpenThread,
}: HomePageProps): React.JSX.Element {
  const actions = [
    { title: 'Start from scratch', detail: 'New project', icon: ScaffoldGlyph, action: onStartFromScratch, primary: false },
    { title: 'Clone from GitHub', detail: 'From GitHub', icon: GitHubGlyph, action: onOpenGitHub, primary: false },
    { title: 'Open Project', detail: 'Local folder', icon: FolderGlyph, action: onOpenProject, primary: false },
  ];
  const recent = [...workspace.threads].sort((a, b) => b.lastActive - a.lastActive).slice(0, 6);

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[720px] flex-col justify-center px-6 py-10 sm:px-10">
      <header className="mb-6 flex flex-col items-start">
        <div className="relative h-7 w-20 overflow-hidden">
          <img className="absolute left-0 top-1/2 h-20 w-20 -translate-y-1/2 object-contain dark:hidden" src={execWordmarkBlack} alt="Exec" />
          <img className="absolute left-0 top-1/2 hidden h-20 w-20 -translate-y-1/2 object-contain dark:block" src={execWordmarkWhite} alt="Exec" />
        </div>
        <div className="mt-1 flex items-center gap-2 pl-1 text-[12.5px] text-muted-foreground">
          <span>Free Plan</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={onOpenProfile}
            className="rounded-sm text-primary transition-colors duration-(--duration-fast) hover:text-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            Upgrade plan
          </button>
        </div>
      </header>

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

      <section className="mt-9" aria-labelledby="recent-projects-heading">
        <div className="mb-2.5 flex items-center text-[11.5px] text-muted-foreground">
          <h2 id="recent-projects-heading" className="font-normal">Recent projects</h2>
          {recent.length > 0 && <span className="ml-auto">View all ({workspace.threads.length})</span>}
        </div>
        {recent.length === 0 ? (
          <div className="border-t border-border py-3 text-[12px] text-muted-foreground">
            Projects you open will appear here.
          </div>
        ) : (
          <div className="flex flex-col border-t border-border pt-1">
            {recent.map((thread) => {
              const project = workspace.projects.find((item) => item.id === thread.projectId);
              return (
                <button
                  type="button"
                  key={thread.id}
                  onClick={() => onOpenThread(thread.id)}
                  className="group -mx-2 flex items-center rounded-md px-2 py-2 text-left text-[12.5px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                  <span className="min-w-0 flex-1 truncate">{project?.name ?? thread.title}</span>
                  <span className="ml-6 max-w-[45%] shrink-0 truncate text-[11.5px] text-muted-foreground">
                    {project?.path ?? thread.worktreePath}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
