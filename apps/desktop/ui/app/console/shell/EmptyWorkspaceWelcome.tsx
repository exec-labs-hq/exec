import { Icon } from '@astryxdesign/core/Icon';
import type { IconType } from '@astryxdesign/core/Icon';

import {
  HarnessGlyph,
  RepoGlyph,
  ToolGlyph,
} from '../../../components/icons/index.js';

interface WelcomeHint {
  icon: IconType;
  title: string;
  detail: string;
  badge: string;
}

const HINTS: readonly WelcomeHint[] = [
  {
    icon: HarnessGlyph,
    title: 'Describe the task',
    detail: 'Write it in the composer, then pick an agent, model, and effort.',
    badge: 'Composer',
  },
  {
    icon: ToolGlyph,
    title: 'Open what you need',
    detail: 'Files, terminals, and documents open as tabs from the plus above.',
    badge: 'Tabs',
  },
  {
    icon: HarnessGlyph,
    title: 'Use Plan mode',
    detail: 'Ask your selected coding agent for a short implementation plan before you start.',
    badge: 'Planning',
  },
];

export interface EmptyWorkspaceWelcomeProps {
  repositoryName?: string | null;
  branch?: string | null;
}

/**
 * Starting context before a worktree has an open tab.
 * Crafted with the sleek Apple macOS Settings design language:
 * clean typography hierarchy, metadata status chip, and an inset grouped table.
 */
export function EmptyWorkspaceWelcome({
  repositoryName,
  branch,
}: EmptyWorkspaceWelcomeProps = {}): React.JSX.Element {
  const hasContext = Boolean(repositoryName || branch);

  return (
    <div className="flex h-full min-h-0 items-center justify-center overflow-y-auto px-6 pb-28 pt-10 sm:px-10">
      <div className="w-full max-w-[560px]">
        {/* Settings-style Header */}
        <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 id="empty-workspace-heading" className="type-display text-foreground">
              Start with a message
            </h1>
            <p className="mt-1 max-w-[480px] type-caption text-muted-foreground">
              Every change stays in this workspace until you review it.
            </p>
          </div>
          {hasContext && (
            <div className="flex shrink-0 items-center self-start sm:self-auto">
              <span className="inline-flex items-center gap-1.5 rounded-pill border border-border/60 bg-muted/70 px-2.5 py-0.5 type-hint font-medium normal-case tracking-normal text-muted-foreground select-none">
                <Icon icon={RepoGlyph} size="xsm" color="inherit" />
                {repositoryName && (
                  <span className="truncate max-w-[140px] font-medium text-foreground">
                    {repositoryName}
                  </span>
                )}
                {repositoryName && branch && (
                  <span className="text-muted-foreground/40 select-none" aria-hidden="true">
                    ·
                  </span>
                )}
                {branch && (
                  <span className="truncate max-w-[120px] font-mono text-[10.5px] text-muted-foreground">
                    {branch}
                  </span>
                )}
              </span>
            </div>
          )}
        </header>

        {/* Settings-style Inset Grouped Section */}
        <section className="mt-6" aria-label="Workflow guidance">
          <ul className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
            {HINTS.map((hint) => (
              <li
                key={hint.title}
                className="group flex items-start justify-between gap-4 px-3.5 py-3 transition-colors duration-(--duration-fast) hover:bg-muted/30"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted text-icon-secondary transition-colors duration-(--duration-fast) group-hover:text-foreground"
                  >
                    <Icon icon={hint.icon} size="sm" color="inherit" />
                  </span>
                  <div className="min-w-0">
                    <p className="type-caption font-medium text-foreground">{hint.title}</p>
                    <p className="mt-0.5 max-w-[420px] type-hint normal-case tracking-normal text-muted-foreground">
                      {hint.detail}
                    </p>
                  </div>
                </div>
                <span className="mt-0.5 shrink-0 rounded-compact-control border border-border/60 bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground select-none">
                  {hint.badge}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
