import { Icon } from '@astryxdesign/core/Icon';
import type { IconType } from '@astryxdesign/core/Icon';
import { HarnessGlyph, PlanGlyph, RepoGlyph, ToolGlyph } from '../shared/icons.js';

interface WelcomeHint {
  icon: IconType;
  title: string;
  detail: string;
}

const HINTS: readonly WelcomeHint[] = [
  {
    icon: HarnessGlyph,
    title: 'Describe the task',
    detail: 'Write it in the composer, then pick an agent, model, and effort.',
  },
  {
    icon: ToolGlyph,
    title: 'Open what you need',
    detail: 'Files, terminals, and documents open as tabs from the plus above.',
  },
  {
    icon: PlanGlyph,
    title: 'Plan longer work',
    detail: 'Turn a large change into a plan and run it step by step.',
  },
];

/**
 * The starting context shown before a worktree has an open tab.
 *
 * It answers three questions at a glance: where am I, what happens when I
 * type, and what else this workspace can hold. It stays a single quiet card
 * so the composer below remains the obvious next action.
 */
export function EmptyWorkspaceWelcome({
  repositoryName,
  branch,
}: {
  repositoryName?: string | null;
  branch?: string | null;
} = {}): React.JSX.Element {
  const context = [repositoryName, branch].filter(Boolean).join(' · ');

  return (
    <div className="flex h-full min-h-0 items-center justify-center overflow-y-auto px-6 pb-28 pt-10 sm:px-10">
      <section
        aria-labelledby="empty-workspace-heading"
        className="w-full max-w-[520px] rounded-card border border-border bg-home-card px-6 py-5 shadow-panel"
      >
        {context && (
          <p className="flex items-center gap-1.5 type-micro text-muted-foreground">
            <Icon icon={RepoGlyph} size="xsm" color="inherit" />
            <span className="truncate">{context}</span>
          </p>
        )}
        <h1 id="empty-workspace-heading" className="mt-3 type-display text-foreground">
          Start with a message
        </h1>
        <p className="mt-1.5 max-w-[46ch] type-caption text-muted-foreground">
          Every change stays in this workspace until you review it.
        </p>

        <ul className="mt-5 space-y-3 border-t border-border pt-4">
          {HINTS.map((hint) => (
            <li key={hint.title} className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="mt-px flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground"
              >
                <Icon icon={hint.icon} size="xsm" color="inherit" />
              </span>
              <span className="min-w-0">
                <span className="block type-caption font-medium text-foreground">{hint.title}</span>
                <span className="mt-0.5 block type-micro text-muted-foreground">{hint.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
