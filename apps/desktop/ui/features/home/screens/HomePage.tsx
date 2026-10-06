/** Branded start canvas. The task composer remains available below it. */
import { Icon } from '@astryxdesign/core/Icon';
import type { ReactNode } from 'react';

import { FolderGlyph, GitHubGlyph, ScaffoldGlyph } from '../../../components/icons/index.js';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import { ExecBrandHeader } from '../components/ExecBrandHeader.js';

export interface HomePageProps {
  workspace: Workspace;
  composer: ReactNode;
  /**
   * Optional custom host selector display for the local computer;
   * integrated into the main composer input by default.
   */
  hostSelector?: ReactNode;
  onOpenRepository: () => void;
  onOpenGitHub: () => void;
  onStartFromScratch: () => void;
  onOpenProfile: () => void;
  /** The inbox: what happened while this person was not looking. */
  notifications: ReactNode;
}

/** Feature-owned Home screen with final Workspace contracts. */
export function HomePage({
  workspace,
  composer,
  hostSelector,
  onOpenRepository,
  onOpenGitHub,
  onStartFromScratch,
  onOpenProfile,
  notifications,
}: HomePageProps): React.JSX.Element {
  const actions = [
    { title: 'Start from scratch', detail: 'New Project', icon: ScaffoldGlyph, action: onStartFromScratch, primary: false },
    { title: 'Open Project', detail: 'Local folder', icon: FolderGlyph, action: onOpenRepository, primary: false },
    { title: 'Clone from GitHub', detail: 'From GitHub', icon: GitHubGlyph, action: onOpenGitHub, primary: false },
  ];
  return (
    <div className="mx-auto flex min-h-full w-full max-w-[720px] min-w-0 min-w-[min(100%,480px)] flex-col justify-center px-6 py-10 sm:px-10">
      <ExecBrandHeader className="mb-6" onOpenProfile={onOpenProfile} />

      <div className="mb-7 relative">
        {composer}
        {hostSelector && (
          <div className="absolute bottom-3 left-4 z-20">
            {hostSelector}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        {actions.map((action) => (
          <button
            type="button"
            key={action.title}
            onClick={action.action}
            className={`group flex min-h-[96px] flex-col justify-between rounded-card border p-4 text-left shadow-inset-hairline transition-all duration-(--duration-fast) ease-standard hover:-translate-y-px hover:border-primary/40 hover:bg-home-card-hover hover:shadow-floating focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 cursor-pointer ${
              action.primary
                ? 'border-primary/30 bg-primary/[0.08] hover:border-primary/50 hover:bg-primary/[0.12]'
                : 'border-border bg-home-card'
            }`}
          >
            <div className="flex size-7 items-center justify-center rounded-compact-control bg-muted/60 text-muted-foreground transition-all duration-(--duration-fast) ease-standard group-hover:scale-105 group-hover:bg-primary/15 group-hover:text-primary">
              <Icon icon={action.icon} size="sm" color="inherit" />
            </div>
            <div>
              <span className="block text-[13px] font-medium text-foreground/90 transition-colors duration-(--duration-fast) group-hover:text-foreground">{action.title}</span>
              <span className="mt-0.5 block text-[10.5px] text-muted-foreground/70 transition-colors duration-(--duration-fast) group-hover:text-muted-foreground">{action.detail}</span>
            </div>
          </button>
        ))}
      </div>

      {/* Where Recent Projects used to be. The sidebar already lists every
          Project, so that section was the same list twice; this is the thing a
          person actually comes back to Home to find out. */}
      {notifications}
    </div>
  );
}
