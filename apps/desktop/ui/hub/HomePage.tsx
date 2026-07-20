/** Compact, Cursor-inspired start canvas. The voice cluster owns the bottom. */
import { Icon } from '@astryxdesign/core/Icon';
import { FolderGlyph, OpenRefGlyph, SkillsGlyph } from '../shared/icons.js';
import type { Workspace } from './workspace-model.js';

interface HomePageProps {
  workspace: Workspace;
  onOpenProject: () => void;
  onOpenGitHub: () => void;
  onQuickStart: () => void;
  onOpenThread: (id: string) => void;
}

export function HomePage({
  workspace,
  onOpenProject,
  onOpenGitHub,
  onQuickStart,
  onOpenThread,
}: HomePageProps): React.JSX.Element {
  const cards = [
    { title: 'Open project', detail: 'Local folder', icon: FolderGlyph, action: onOpenProject },
    { title: 'Clone repo', detail: 'From GitHub', icon: OpenRefGlyph, action: onOpenGitHub },
    { title: 'Quick start', detail: 'Voice scratchpad', icon: SkillsGlyph, action: onQuickStart },
  ];
  const recent = [...workspace.threads].sort((a, b) => b.lastActive - a.lastActive).slice(0, 6);

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[660px] flex-col justify-center px-8 pb-44 pt-16">
      <header className="mb-8">
        <p className="ml-12 mt-0.5 text-[12px] text-muted-foreground">Voice-first coding workspace</p>
      </header>

      <div className="grid grid-cols-3 gap-3">
        {cards.map((card) => (
          <button
            type="button"
            key={card.title}
            onClick={card.action}
            className="group flex h-[92px] flex-col justify-between rounded-[10px] border border-white/[0.075] bg-home-card p-3.5 text-left transition-[border-color,background,transform] duration-(--duration-fast) hover:-translate-y-px hover:border-white/[0.13] hover:bg-home-card-hover"
          >
            <span className="text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
              <Icon icon={card.icon} size="sm" color="inherit" />
            </span>
            <div>
              <div className="text-[12.5px] text-foreground">{card.title}</div>
              <div className="mt-0.5 text-[10.5px] text-muted-foreground">{card.detail}</div>
            </div>
          </button>
        ))}
      </div>

      <section className="mt-8">
        <div className="mb-2 flex items-center text-[11.5px] text-muted-foreground">
          <span>Recent projects</span>
          {recent.length > 0 && <span className="ml-auto">View all ({workspace.threads.length})</span>}
        </div>
        {recent.length === 0 ? (
          <div className="border-t border-border py-3 text-[12px] text-muted-foreground">Projects you open will appear here.</div>
        ) : (
          <div className="flex flex-col">
            {recent.map((thread) => {
              const repo = workspace.repositories.find((item) => item.id === thread.repoId);
              return (
                <button
                  type="button"
                  key={thread.id}
                  onClick={() => onOpenThread(thread.id)}
                  className="flex items-center rounded-md py-1.5 text-left text-[12.5px] text-muted-foreground transition-colors hover:text-foreground"
                >
                  <span className="min-w-0 flex-1 truncate">{repo?.name ?? thread.title}</span>
                  <span className="ml-6 shrink-0 text-[11.5px] text-muted-foreground">{repo?.branch ? `~/Desktop/${repo.name}` : 'Scratch'}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
